import assert from "node:assert/strict";
import { test } from "node:test";
import { spreadPctOf } from "../src/auto.js";
import type { AutoDecision } from "../src/auto.js";
import { until } from "./fake-tws.js";
import { autoRig, knowMoreTickers, pull, W0 } from "./scenes.js";

// The spread rule (`auto.maxSpreadPct`) for Option A PULL automation.

const ABCD_CONID = 111;

function verdict(decision: AutoDecision | undefined): [string, string] | undefined {
  return decision === undefined ? undefined : [decision.action, decision.reason];
}

test("spreadPctOf: computes (ask - bid) / mid * 100 cleanly, null for missing/invalid quotes", () => {
  assert.equal(spreadPctOf(2.48, 2.52), 1.6);
  assert.equal(spreadPctOf(2.3, 2.6), 12.24);
  assert.equal(spreadPctOf(2.5, 2.5), 0);
  assert.equal(spreadPctOf(null, 2.5), null);
  assert.equal(spreadPctOf(2.5, null), null);
  assert.equal(spreadPctOf(2.6, 2.5), null);
  assert.equal(spreadPctOf(0, 2.5), null);
});

test("spread: skips cyan PULL with wide live spread (> 2%) and allows tight spread in both WatchOnly and On", async (t) => {
  const a = await autoRig(t, {
    mode: "watch",
    now: W0,
    spreadWaitMs: 200,
    world: knowMoreTickers,
    config: (c) => {
      c.auto.maxSpreadPct = 2.0;
      c.auto.maxRedDeltaPct = 0;
    },
  });

  // Wide spread: bid 2.45, ask 2.55 -> 4.0% > 2.0% -> skipped (wide_spread)
  const pWide = a.send(pull(W0, { ticker: "ABCD" }));
  await until(() => a.world.streams().length === 1, "spread stream");
  a.world.tick(ABCD_CONID, "bid", 2.45);
  a.world.tick(ABCD_CONID, "ask", 2.55);
  const wide = await pWide;
  assert.deepEqual(verdict(wide), ["skipped", "wide_spread"]);
  assert.equal(wide?.spread_pct, 4);
  assert.deepEqual(a.world.streams(), []);

  // Tight spread: bid 2.50, ask 2.52 -> 0.8% <= 2.0% -> would_place!
  const pTight = a.send(pull(W0 + 1000, { ticker: "ABCD" }));
  await until(() => a.world.streams().length === 1, "tight spread stream");
  a.world.tick(ABCD_CONID, "bid", 2.5);
  a.world.tick(ABCD_CONID, "ask", 2.52);
  const tight = await pTight;
  assert.deepEqual(verdict(tight), ["would_place", "watch"]);
  assert.equal(tight?.spread_pct, 0.8);
  assert.deepEqual(a.world.streams(), []);
});

test("spread: missing quote or one-sided quote fails open so a valid PULL is not lost to a silent stream", async (t) => {
  const a = await autoRig(t, {
    mode: "on",
    now: W0,
    spreadWaitMs: 30,
    config: (c) => {
      c.auto.maxSpreadPct = 2.0;
      c.auto.maxRedDeltaPct = 0;
    },
  });
  const d = await a.send(pull(W0, { ticker: "ABCD" }));
  assert.deepEqual(verdict(d), ["placed", "placed"]);
  assert.equal(d?.spread_pct, null);
});
