import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { AutoDecision } from "../src/auto.js";
import { spreadPctOf } from "../src/auto.js";
import type { Config } from "../src/config.js";
import { until } from "./fake-tws.js";
import { autoRig, boughtAll, knowMoreTickers, pop, RecordingJournal, taken } from "./scenes.js";
import type { AutoRig } from "./scenes.js";

// The spread rule (`auto.maxSpreadPct`, 2026-12-04). The operator's first paper day of the live plan had a buy waiting on
// MKZR with the bid at 0.91 and the ask at 1.08, and EHGO and GP bought across 5-7% spreads; on the logged quotes of three
// days the six buys over 5% were four stops and two flat ("ok, let's apply them"). A POP whose stock's bid and ask stand
// further apart than the limit (in % of their middle) is skipped, `wide_spread`. The quote is asked for when the alert
// comes; only a POP that passed everything else waits for it; with no quote the POP goes through.
//
// ABCD is contract 111, WXYZ 222. The default POP: ABCD at 2.50.

const ABCD = 111;
const WXYZ = 222;

function verdict(decision: AutoDecision | undefined): [string, string] | undefined {
  return decision === undefined ? undefined : [decision.action, decision.reason];
}

function rig(t: TestContext, mode: "on" | "watch" = "on", set: (config: Config) => void = () => undefined, journal?: RecordingJournal): Promise<AutoRig> {
  return autoRig(t, {
    mode,
    spreadWaitMs: 60,
    world: knowMoreTickers,
    ...(journal === undefined ? {} : { journal }),
    config: (config) => {
      config.auto.maxSpreadPct = 5;
      set(config);
    },
  });
}

/** Sends a POP and, once its quote stream is open, lets TWS say the bid and the ask. */
async function sendWithQuote(a: AutoRig, conid: number, bid: number | null, ask: number | null, overrides: Parameters<typeof pop>[1] = {}): Promise<AutoDecision | undefined> {
  const pending = a.send(pop(a.clock.now, overrides));
  await until(() => a.world.streams().some((stream) => stream.conId === conid), "the spread rule's quote stream");
  if (bid !== null) a.world.tick(conid, "bid", bid);
  if (ask !== null) a.world.tick(conid, "ask", ask);
  return pending;
}

test("spread: the gap between bid and ask in percent of their middle; no reading with a side missing or the two crossed", () => {
  assert.deepEqual(
    [spreadPctOf({ bid: 0.91, ask: 1.08 }), spreadPctOf({ bid: 2.49, ask: 2.51 }), spreadPctOf({ bid: null, ask: 2.5 }), spreadPctOf({ bid: 2.6, ask: 2.5 }), spreadPctOf(null)],
    [17.09, 0.8, null, null, null],
  );
});

test("spread: a POP across a spread over the limit is skipped and says both sides; nothing goes to TWS", async (t) => {
  const a = await rig(t);
  const wide = await sendWithQuote(a, ABCD, 2.3, 2.6);
  assert.deepEqual([verdict(wide), wide?.text, wide?.spread_pct], [["skipped", "wide_spread"], "the spread is 12.24% (bid 2.30, ask 2.60; the limit is 5%)", 12.24]);
  assert.deepEqual(a.world.allPlaced(), []);
  assert.equal(a.auto.status().rule.max_spread_pct, 5);
  await until(() => a.world.streams().length === 0, "the stream closed");
});

test("spread: within the limit the POP is bought, and its decision carries the spread it read", async (t) => {
  const a = await rig(t);
  const narrow = await sendWithQuote(a, ABCD, 2.49, 2.51);
  assert.deepEqual([verdict(narrow), narrow?.spread_pct], [["placed", "placed"], 0.8]);
  assert.equal(a.world.allPlaced().length, 3);
  // exactly at the limit is not over it
  const edge = await sendWithQuote(a, WXYZ, 2.4390244, 2.5641026, { ticker: "WXYZ" });
  assert.deepEqual([verdict(edge), edge?.spread_pct], [["placed", "placed"], 5]);
});

test("spread: with no quote from TWS in time, or one side only, the POP goes through", async (t) => {
  const a = await rig(t);
  const silent = await a.send(pop(a.clock.now));
  assert.deepEqual([verdict(silent), silent?.spread_pct], [["placed", "placed"], null]);
  const oneSide = await sendWithQuote(a, WXYZ, null, 2.6, { ticker: "WXYZ" });
  assert.deepEqual([verdict(oneSide), oneSide?.spread_pct], [["placed", "placed"], null]);
});

test("spread: a POP another rule skips does not wait for the quote, and carries no spread", async (t) => {
  const a = await rig(t, "on", (config) => (config.auto.minPrice = 3));
  const cheap = await a.send(pop(a.clock.now));
  assert.deepEqual(verdict(cheap), ["skipped", "under_min_price"]);
  assert.equal("spread_pct" in (cheap ?? {}), false);
  await until(() => a.world.streams().length === 0, "the stream closed");
});

test("spread: Watch only goes by it too", async (t) => {
  const a = await rig(t, "watch");
  assert.deepEqual(verdict(await sendWithQuote(a, ABCD, 2.3, 2.6)), ["skipped", "wide_spread"]);
  assert.deepEqual(verdict(await sendWithQuote(a, WXYZ, 2.49, 2.51, { ticker: "WXYZ" })), ["would_place", "would_place"]);
  assert.deepEqual(a.world.allPlaced(), []);
});

test("spread: with the rule off no quote is asked for", async (t) => {
  const a = await rig(t, "on", (config) => (config.auto.maxSpreadPct = 0));
  const decision = await a.send(pop(a.clock.now));
  assert.deepEqual(verdict(decision), ["placed", "placed"]);
  assert.equal("spread_pct" in (decision ?? {}), false);
  assert.deepEqual(a.world.streams(), []);
});

test("spread: a buy that fills while the quote is read counts: the rule is gone through again after the wait", async (t) => {
  // The range pays for one trade.
  const a = await rig(t, "on", (config) => (config.auto.windows = [{ start: "04:00", end: "05:00", amountUsd: 400, budgetUsd: 400 }]));
  const first = await sendWithQuote(a, ABCD, 2.49, 2.51);
  assert.deepEqual(verdict(first), ["placed", "placed"]);
  taken(a, first?.order_id ?? 0);
  const pending = a.send(pop(a.clock.now, { ticker: "WXYZ" }));
  await until(() => a.world.streams().some((stream) => stream.conId === WXYZ), "the second POP's quote stream");
  boughtAll(a, first?.order_id ?? 0); // the range's one trade, while the second POP waits for its quote
  a.world.tick(WXYZ, "bid", 2.49);
  a.world.tick(WXYZ, "ask", 2.51);
  const second = await pending;
  assert.deepEqual([verdict(second), second?.spread_pct], [["skipped", "day_full"], 0.8]);
  assert.equal(a.world.allPlaced().length, 3);
});

test("spread: with the quote log on, the rule's reading is the log's: one stream, one auto_quote line with the same spread", async (t) => {
  const log = new RecordingJournal();
  const a = await rig(t, "on", (config) => (config.auto.logQuotes = true), log);
  const wide = await sendWithQuote(a, ABCD, 2.3, 2.6);
  assert.deepEqual(verdict(wide), ["skipped", "wide_spread"]);
  await a.auto.quotesIdle();
  const lines = log.lines.filter((line) => line["type"] === "auto_quote");
  assert.deepEqual(
    lines.map((line) => [line["ticker"], line["bid"], line["ask"], line["spread_pct"]]),
    [["ABCD", 2.3, 2.6, 12.24]],
  );
  // one reqMktData for the stock: the log did not read a quote of its own
  const asked = a.world.instances.flatMap((ib) => ib.callsOf("reqMktData"));
  assert.equal(asked.length, 1);
});
