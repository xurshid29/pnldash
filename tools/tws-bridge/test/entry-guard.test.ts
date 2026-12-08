import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { EntryGuard } from "../src/entry-guard.js";
import { sleep, until } from "./fake-tws.js";
import { rig } from "./harness.js";
import type { Rig, RigOptions } from "./harness.js";
import { answering, autoBuyNow, both, boughtAll, boughtPart, confirmsCancels, taken, W0, waitingStop } from "./scenes.js";

// A buy that has triggered and does not fill (`auto.entryUnfilledSec`, 2026-12-08; src/entry-guard.ts).
// The operator, after a paper day of failed breakouts: "let's build" it.
//
// The automation's buy as in the other tests: alert 2.50 → BUY STP LMT 150 ABCD, trigger 2.63, limit
// 2.66 (1000); take-profit 3.16 (1001), stop 2.36 (1002). TWS reports a waiting stop "PreSubmitted"
// and one that has triggered "Submitted". The limit here: 15 seconds.

const SETTLE = 60;

interface GuardRig extends Rig {
  guard: EntryGuard;
}

async function guarded(t: TestContext, options: RigOptions & { unfilledSec?: number } = {}): Promise<GuardRig> {
  const r = await rig(t, {
    now: W0,
    ...options,
    world: both(
      answering(() => false),
      confirmsCancels,
      options.world ?? (() => undefined),
    ),
  });
  const guard = new EntryGuard({
    unfilledSec: options.unfilledSec ?? 15,
    bridge: r.bridge,
    journal: r.journal,
    clock: () => r.clock.now,
    say: (message) => r.said.push(message),
    everyMs: 5,
  });
  t.after(() => guard.close());
  return { ...r, guard };
}

const settle = (): Promise<void> => sleep(SETTLE);
const cancels = (r: Rig): unknown[] => r.world.current.callsOf("cancelOrder").map((call) => call.args[0]);
const order = (r: Rig, i = 0) => {
  const record = r.bridge.orders()[i];
  assert.ok(record !== undefined);
  return record;
};

/** The automation's buy placed and waiting for its trigger; → its order id. */
async function waiting(r: Rig): Promise<number> {
  const record = await r.bridge.autoOrder(autoBuyNow(r));
  taken(r, record.order_id);
  r.clock.now += 1000;
  return record.order_id;
}

/** TWS says the buy has triggered: it works as a limit order now, nothing filled. */
function triggered(r: Rig, id: number): void {
  r.world.current.emit("orderStatus", id, "Submitted", 0, 150, 0);
}

test("guard: a buy that has triggered and filled nothing in 15 s is cancelled, once, with its reason", async (t) => {
  const r = await guarded(t);
  const id = await waiting(r);
  triggered(r, id);
  assert.deepEqual(r.guard.timing(), [id]);
  r.clock.now += 14_900;
  await settle();
  assert.deepEqual(cancels(r), []);
  r.clock.now += 200;
  await until(() => cancels(r).length === 1, "the cancel");
  assert.deepEqual(cancels(r), [id]);
  const line = r.journal.ofType("auto_unfilled")[0];
  assert.deepEqual([line?.["order_id"], line?.["ticker"], line?.["trigger"], line?.["limit"], line?.["secs"]], [id, "ABCD", 2.63, 2.66, 15]);
  assert.equal(r.journal.ofType("cancel").at(-1)?.["why"], "triggered and nothing filled in 15 s");
  assert.ok(r.said.some((one) => /its buy triggered at 2\.63 and filled nothing in 15 s: cancelled/.test(one)));
  await until(() => order(r).status === "Cancelled", "TWS's word");
  // Not asked a second time, and nothing else was touched.
  r.clock.now += 60_000;
  await settle();
  assert.deepEqual(cancels(r), [id]);
  assert.deepEqual(r.guard.timing(), []);
  assert.equal(r.journal.ofType("auto_unfilled").length, 1);
  assert.deepEqual(r.world.allModified(), []);
});

test("guard: a buy that fills in its first seconds is left alone, and so is one that fills a part", async (t) => {
  const r = await guarded(t);
  const id = await waiting(r);
  triggered(r, id);
  r.clock.now += 9_000;
  boughtAll(r, id);
  assert.deepEqual(r.guard.timing(), []);
  r.clock.now += 60_000;
  await settle();
  assert.deepEqual(cancels(r), []);
  assert.deepEqual(r.journal.ofType("auto_unfilled"), []);

  // A part filled: it is a position, with its bracket; the rest of the buy is not this rule's.
  const part = await guarded(t);
  const pid = await waiting(part);
  triggered(part, pid);
  boughtPart(part, pid, 60);
  assert.deepEqual(part.guard.timing(), []);
  part.clock.now += 60_000;
  await settle();
  assert.deepEqual(cancels(part), []);
});

test("guard: a buy that has not triggered is never this rule's, however long it waits; nor is a clicked one that has", async (t) => {
  const r = await guarded(t);
  await waiting(r);
  r.clock.now += 600_000;
  await settle();
  assert.deepEqual(cancels(r), []);
  assert.deepEqual(r.guard.timing(), []);

  // The operator's own "Buy if ≥": triggered and resting. Theirs.
  const click = await guarded(t);
  const ib = await waitingStop(click);
  ib.emit("orderStatus", 1000, "Submitted", 0, 100, 0);
  assert.equal(order(click).source, "click");
  click.clock.now += 60_000;
  await settle();
  assert.deepEqual(cancels(click), []);
  assert.deepEqual(click.guard.timing(), []);
});

test("guard: off (0, the default) nothing is timed and nothing cancelled", async (t) => {
  const r = await guarded(t, { unfilledSec: 0 });
  const id = await waiting(r);
  triggered(r, id);
  r.clock.now += 600_000;
  await settle();
  assert.deepEqual(r.guard.timing(), []);
  assert.deepEqual(cancels(r), []);
  assert.equal(r.config.auto.entryUnfilledSec, 0);
});

test("guard: the seconds count from the trigger, not from when the buy was placed", async (t) => {
  const r = await guarded(t);
  const id = await waiting(r);
  // Ten minutes of waiting under its trigger, then it triggers.
  r.clock.now += 600_000;
  await settle();
  triggered(r, id);
  r.clock.now += 10_000;
  await settle();
  assert.deepEqual(cancels(r), []);
  r.clock.now += 5_100;
  await until(() => cancels(r).length === 1, "the cancel");
});

test("guard: a buy found triggered when the bridge starts counts from then; with TWS away the cancel waits for it", async (t) => {
  // The guard starts after the buy has triggered (a restart): its 15 s begin at the start.
  const r = await rig(t, { now: W0, world: both(answering(() => false), confirmsCancels) });
  const id = await waiting(r);
  triggered(r, id);
  r.clock.now += 30_000;
  const guard = new EntryGuard({ unfilledSec: 15, bridge: r.bridge, journal: r.journal, clock: () => r.clock.now, everyMs: 5 });
  t.after(() => guard.close());
  assert.deepEqual(guard.timing(), [id]);
  r.clock.now += 14_000;
  await settle();
  assert.deepEqual(cancels(r), []);
  r.clock.now += 1_500;
  await until(() => cancels(r).length === 1, "the cancel");

  // TWS is away when the 15 s are up: nothing can be cancelled, and nothing is written; it is asked when TWS is back.
  const away = await guarded(t);
  const aid = await waiting(away);
  triggered(away, aid);
  away.world.mode = "refuse";
  away.world.drop();
  await until(() => !away.link.isReady(), "TWS gone");
  away.clock.now += 20_000;
  await settle();
  assert.deepEqual(away.journal.ofType("auto_unfilled"), []);
  away.world.mode = "accept";
  await until(() => away.link.isReady(), "TWS back");
  away.world.current.emit("orderStatus", aid, "Submitted", 0, 150, 0);
  await until(() => away.journal.ofType("auto_unfilled").length === 1, "the cancel, on the new connection");
  assert.deepEqual(away.world.current.callsOf("cancelOrder").map((call) => call.args[0]), [aid]);
});

test("guard: closed, it cancels nothing more", async (t) => {
  const r = await guarded(t);
  const id = await waiting(r);
  triggered(r, id);
  r.guard.close();
  r.clock.now += 60_000;
  await settle();
  assert.deepEqual(cancels(r), []);
});
