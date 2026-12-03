import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { until } from "./fake-tws.js";
import { buy } from "./harness.js";
import { autoRig, boughtAll, changes, knowMoreTickers, pop, taken } from "./scenes.js";
import type { AutoRig } from "./scenes.js";

// The take-profit's size as TWS has it (2026-12-04). The automation's take-profit is for a part of the shares (a quarter
// in the operator's file; half by default, as here: 75 of 150), and the stop of the rest trails once that part has sold.
// On 2026-12-03 TWS's order list showed such take-profits at the buy's whole size (sent for 67, listed 0/270): one that
// fills by itself at that size sells everything at the first target. So TWS's own size of every order is written down
// (`tws_qty`), and a take-profit of the automation that TWS reports larger than its part goes back with its own size:
// once while the buy waits, once after it has filled.
//
// The default buy: ABCD, 150 shares, order 1000; its take-profit 1001 for 75 at 3.16; its stop 1002.

const SEC = 1000;

function lines(a: AutoRig, type: string): Array<Record<string, unknown>> {
  return a.journal.ofType(type).map(({ type: _type, ...fields }) => fields);
}

async function bracket(t: TestContext): Promise<AutoRig> {
  const a = await autoRig(t, { mode: "on", world: knowMoreTickers });
  const decision = await a.send(pop(a.clock.now));
  assert.deepEqual([decision?.action, decision?.order_id, decision?.plan?.qty], ["placed", 1000, 150]);
  assert.equal(a.bridge.orders()[0]?.sent.take_profit_qty, 75);
  taken(a, 1000);
  return a;
}

/** TWS reports the take-profit with this size; a second of the bridge's clock passes, and the resize's short wait. */
async function twsHasTakeProfitFor(a: AutoRig, qty: number, modifiedBy: number): Promise<void> {
  a.world.current.reports(1001, { totalQuantity: qty });
  a.clock.now += SEC;
  await until(() => a.world.allModified().length >= modifiedBy, `change ${modifiedBy} to an order`);
}

test("tp size: TWS's own size of an order is written down once, and again when it changes", async (t) => {
  const a = await bracket(t);
  a.world.current.reports(1001); // as sent: for 75
  a.world.current.reports(1001);
  a.world.current.reports(1002);
  assert.deepEqual(lines(a, "tws_qty"), [
    { order_id: 1000, ticker: "ABCD", leg: "take_profit", leg_order_id: 1001, qty: 75, was: 75 },
    { order_id: 1000, ticker: "ABCD", leg: "stop", leg_order_id: 1002, qty: 150, was: 150 },
  ]);
  a.clock.now += SEC;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(a.world.allModified(), []); // TWS has it as sent: nothing to put right
});

test("tp size: a take-profit TWS reports at the buy's whole size goes back with its own, and TWS's answer is written down", async (t) => {
  const a = await bracket(t);
  await twsHasTakeProfitFor(a, 150, 1);
  assert.deepEqual(changes(a.world.current), [[1001, 75, 3.16, undefined]]);
  assert.deepEqual(lines(a, "tp_resized"), [{ order_id: 1000, ticker: "ABCD", leg_order_id: 1001, from: 150, to: 75, when: "waiting" }]);
  // TWS takes it: its report says 75, and nothing more is sent
  a.world.current.reports(1001);
  assert.deepEqual(lines(a, "tws_qty").map((line) => [line["leg"], line["qty"], line["was"]]), [
    ["take_profit", 150, 75],
    ["take_profit", 75, 75],
  ]);
  a.clock.now += SEC;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(a.world.allModified().length, 1);
  assert.deepEqual([a.bridge.orders()[0]?.error, a.bridge.orders()[0]?.legs.take_profit?.status], [null, "PreSubmitted"]);
});

test("tp size: TWS keeps the larger size: one try while the buy waits, one more once it has filled, then no more", async (t) => {
  const a = await bracket(t);
  await twsHasTakeProfitFor(a, 150, 1);
  // TWS says 150 again: written down, and not sent a second time while the buy waits
  a.world.current.reports(1001, { totalQuantity: 150 });
  a.clock.now += SEC;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(a.world.allModified().length, 1);
  assert.deepEqual(lines(a, "tws_qty").map((line) => [line["qty"], line["was"]]), [
    [150, 75],
    [150, 75],
  ]);

  boughtAll(a, 1000);
  a.clock.now += SEC;
  await until(() => a.world.allModified().length === 2, "the resize after the fill");
  assert.deepEqual(changes(a.world.current)[1], [1001, 75, 3.16, undefined]);
  assert.deepEqual(lines(a, "tp_resized").map((line) => [line["from"], line["to"], line["when"]]), [
    [150, 75, "waiting"],
    [150, 75, "filled"],
  ]);
  a.world.current.reports(1001, { totalQuantity: 150 });
  a.clock.now += SEC;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(a.world.allModified().length, 2);
});

test("tp size: TWS refuses the resize: a note on the order, the take-profit left as it was, no error", async (t) => {
  const a = await bracket(t);
  await twsHasTakeProfitFor(a, 150, 1);
  a.world.current.emit("error", new Error("Order rejected - reason:The size of an attached order cannot be changed"), 201, 1001);
  const refused = lines(a, "change_refused");
  assert.equal(refused.length, 1);
  assert.match(String(refused[0]?.["note"]), /^TWS did not take the take-profit's own size: take-profit: Order rejected/);
  const record = a.bridge.orders()[0];
  assert.deepEqual([record?.error, record?.legs.take_profit?.status, record?.status], [null, "PreSubmitted", "PreSubmitted"]);
  assert.match(String(record?.note), /^TWS did not take the take-profit's own size/);
});

test("tp size: a clicked order's take-profit is for all its shares and is never resized", async (t) => {
  const a = await autoRig(t, { mode: "on", world: knowMoreTickers });
  const click = await a.bridge.order(buy());
  const takeProfitId = a.bridge.orders()[0]?.sent.order_ids.take_profit ?? 0;
  assert.equal(a.bridge.orders()[0]?.sent.take_profit_qty ?? a.bridge.orders()[0]?.sent.qty, click.qty);
  a.world.current.reports(takeProfitId, { totalQuantity: click.qty + 50 });
  a.clock.now += SEC;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(a.world.allModified(), []);
  assert.equal(lines(a, "tws_qty").length, 1);
});
