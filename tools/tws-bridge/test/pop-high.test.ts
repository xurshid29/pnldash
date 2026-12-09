import assert from "node:assert/strict";
import { test } from "node:test";
import type { AutoDecision } from "../src/auto.js";
import { autoRig, pop, W0 } from "./scenes.js";

// The POP bought on a break of its candle's high (`auto.entryFrom` "high", 2026-12-03). The operator: "buying above the
// POP candle high seems like a good opportunity to catch the stock who has an intention to move higher", then "let's build
// it", after research/ema-vwap/pop_break_study.py (3-minute candles: the buy 1% over the POP candle's high, waiting 15
// minutes, ahead of the buy 7% over its close on every day measured). The alert carries the high (script v56's `| high`,
// the feed's `pop_high`). The default POP here: ABCD at 2.50 whose candle's high was 2.70.

/** A POP whose alert carries its candle's high (the feed's `pop_high`). */
const popH = (at: number, high: number, overrides: Parameters<typeof pop>[1] = {}) => {
  const base = pop(at, overrides);
  return { ...base, setup: { ...base.setup, pop_high: high } };
};

const DEC = (d: AutoDecision | undefined): [string, string] | undefined => (d === undefined ? undefined : [d.action, d.reason]);

function highRig(t: Parameters<typeof autoRig>[0], mode: "watch" | "on", over = 1) {
  return autoRig(t, {
    mode,
    config: (config) => {
      config.auto.entryFrom = "high";
      config.auto.entryOverHighPct = over;
      config.auto.entryValidSec = 900;
    },
  });
}

test("pop high: the waiting buy triggers 1% over the POP candle's high (not 5% over its close), waits 15 minutes, and says so", async (t) => {
  const a = await highRig(t, "watch");
  const decision = await a.send(popH(W0, 2.7));
  assert.deepEqual(DEC(decision), ["would_place", "would_place"]);
  // 2.70 + 1% = 2.727, to the nearest tick 2.73; its limit 1% over that, rounded up: 2.76
  assert.deepEqual([decision?.plan?.trigger, decision?.plan?.limit], [2.73, 2.76]);
  assert.equal(decision?.pop_high, 2.7);
  assert.match(String(decision?.text), /^would buy if ≥ 2\.73 \(1% over its POP candle's high 2\.70\): \d+ shares \(\$400\), .*, waiting 15 min$/);
  assert.equal(decision?.plan?.good_until, new Date(W0 + 900_000).toISOString());
  const rule = a.auto.status().rule;
  assert.deepEqual([rule.entry_from, rule.entry_over_high_pct, rule.entry_valid_sec], ["high", 1, 900]);
});

test("pop high: an alert without the high is skipped and says what is missing; a high under the price buys over the price", async (t) => {
  const a = await highRig(t, "watch");
  const blind = await a.send(pop(W0));
  assert.deepEqual([DEC(blind), blind?.text], [["skipped", "no_high"], "the alert does not say its POP candle's high (script v56 must be in the alert)"]);
  const odd = await a.send(popH(W0, 2.4, { ticker: "WXYZ" }));
  assert.deepEqual([DEC(odd), odd?.plan?.trigger], [["would_place", "would_place"], 2.53]);
});

test("pop high: On, TWS gets a stop-limit buy at the high's trigger, good for the 15 minutes, with the exits from it", async (t) => {
  const a = await highRig(t, "on", 0.5);
  const decision = await a.send(popH(W0, 2.7));
  assert.deepEqual(DEC(decision), ["placed", "placed"]);
  const [buy, tp, stop] = a.world.allPlaced();
  // 2.70 + 0.5% = 2.7135 → 2.71; the exits as set from the trigger (the rig's take-profit and stop)
  assert.deepEqual([buy?.order.orderType, buy?.order.auxPrice, buy?.order.tif], ["STP LMT", 2.71, "GTD"]);
  assert.match(String(decision?.text), /^buys if ≥ 2\.71 \(0\.5% over its POP candle's high 2\.70\): /);
  assert.ok((tp?.order.lmtPrice ?? 0) > 2.71 && (stop?.order.auxPrice ?? 9) < 2.71);
  assert.equal(a.bridge.orders()[0]?.sent.trigger, 2.71);
});

test("pop high: with entryFrom close (the default) the high is read and nothing else changes", async (t) => {
  const a = await autoRig(t, { mode: "watch" });
  const before = await a.send(pop(W0));
  const withHigh = await a.send(popH(W0, 2.7, { ticker: "WXYZ" }));
  assert.equal(a.auto.status().rule.entry_from, "close");
  assert.deepEqual([withHigh?.plan?.trigger, withHigh?.pop_high], [before?.plan?.trigger, 2.7]);
  assert.doesNotMatch(String(withHigh?.text), /POP candle's high/);
});

test("pop high: maxTriggerGapPct skips huge-wick POPs whose trigger sits too far above the alert close", async (t) => {
  const a = await autoRig(t, {
    mode: "watch",
    config: (config) => {
      config.auto.entryFrom = "high";
      config.auto.entryOverHighPct = 1;
      config.auto.maxTriggerGapPct = 5;
      config.auto.entryValidSec = 900;
    },
  });
  assert.equal(a.auto.status().rule.max_trigger_gap_pct, 5);
  // price 2.50, high 2.70 → trigger 2.727 (+9.1% over close) > 5% → skipped
  const wide = await a.send(popH(W0, 2.7, { ticker: "WIDE" }));
  assert.deepEqual(DEC(wide), ["skipped", "wide_trigger_gap"]);
  assert.match(String(wide?.text), /9\.1% above the alert's price 2\.50 \(the limit is 5%\)/);
  // price 2.50, high 2.58 → trigger 2.6058 (+4.2% over close) <= 5% → allowed
  const tight = await a.send(popH(W0, 2.58, { ticker: "TITE" }));
  assert.deepEqual(DEC(tight), ["would_place", "would_place"]);
});
