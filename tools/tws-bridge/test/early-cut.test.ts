import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { BAND_BAR_SEC } from "../src/band.js";
import { cutAt, cutLevels } from "../src/cut.js";
import { FileJournal } from "../src/journal.js";
import type { Candle } from "../src/link.js";
import { ExitWatch } from "../src/watch.js";
import { sleep, until } from "./fake-tws.js";
import type { FakeTws } from "./fake-tws.js";
import { rig, TOKEN } from "./harness.js";
import type { Rig, RigOptions } from "./harness.js";
import { answering, autoBuyNow, autoHolding, both, boughtAll, boughtPart, changes, confirmsCancels, fill, knowMoreTickers, taken, tempDir, W0 } from "./scenes.js";

// The "never worked" cut (`auto.earlyCut`, 2026-12-08; src/cut.ts, src/watch.ts "the never worked
// cut"). The operator: "I'm trying to cut loss earlier as possible, so they don't hurt the
// profitable ones", then "yes, lets build it".
//
// The trade, as in the other exit tests: alert 2.50 → 150 ABCD bought at 2.64 a second after W0;
// take-profit 3.16 for all 150 (1001); stop 2.36 / 2.28 (1002). The cut's prices from the 2.64 the
// shares cost: a close under 2.5608 (3% under), by a trade that has not seen 2.7192 (3% over).
// A sell's limit is the bid less 2%, down.
//
// W0 is 04:30:00 New York, the end of a 3-minute candle: the buy is placed at W0, so its own candle
// and the trade's first is [W0, W0 + 3 min). The candles are read 3 s after a candle's end, and
// TWS's answer always holds the candle still forming too.

const BAR = BAND_BAR_SEC * 1000;
const LAG = 3000;
const SETTLE = 70;

/** A candle: its close, or its close and its high. */
type Spec = number | [close: number, high: number];
/** Thirty candles before the trade, near 2.52. */
const QUIET: Spec[] = Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? 2.5 : 2.54));

/** 3-minute candles, one for each spec, the last of them ending at `endMs`. */
function bars(specs: Spec[], endMs: number): Candle[] {
  return specs.map((spec, i) => {
    const [c, h] = typeof spec === "number" ? [spec, spec] : spec;
    return { t: (endMs - (specs.length - i) * BAR) / 1000, o: c, h, l: Math.min(c, h), c, v: 1000, n: 10 };
  });
}

interface CutRig extends Rig {
  watch: ExitWatch;
}

/** A rig with the exit watch over it: the plain bracket, the cut selling, the band's rule off, TWS answering every change. */
async function cutting(t: TestContext, options: RigOptions = {}): Promise<CutRig> {
  const r = await rig(t, {
    now: W0,
    ...options,
    world: both(
      answering(() => false),
      options.world ?? (() => undefined),
    ),
    config: (c) => {
      c.auto.takeProfitPortion = 1;
      c.auto.stopToEntryAtPct = 0;
      c.auto.trailPct = 0;
      c.auto.earlyCut = "sell";
      c.auto.tpGraceMs = 30;
      c.auto.stopGraceMs = 20;
      c.auto.resellMs = 40;
      options.config?.(c);
    },
  });
  const watch = new ExitWatch({
    auto: r.config.auto,
    bridge: r.bridge,
    link: r.link,
    journal: options.journal ?? r.journal,
    clock: () => r.clock.now,
    say: (message) => r.said.push(message),
    idleLookMs: 5,
  });
  t.after(() => watch.close());
  return { ...r, watch };
}

function quote(r: Rig, field: "bid" | "ask" | "last", price: number): void {
  if (field === "bid") r.world.bids.set("ABCD", price);
  r.world.tick(111, field, price);
}

function history(r: Rig, specs: Spec[], endMs: number): void {
  r.world.history.set("ABCD", bars(specs, endMs));
}

const settle = (): Promise<void> => sleep(SETTLE);
const cutLines = (r: Rig): unknown[] => r.journal.ofType("auto_cut").map((line) => line["what"]);
const watchLines = (r: Rig): unknown[] => r.journal.ofType("auto_watch").map((line) => line["what"]);
const asked = (r: Rig): number => r.world.instances.reduce((n, ib) => n + ib.callsOf("reqHistoricalData").length, 0);
const order = (r: Rig) => {
  const record = r.bridge.orders()[0];
  assert.ok(record !== undefined);
  return record;
};

/** The trade held from a second after W0, and the first read (3 s after W0) in: the buy's own candle is still forming. */
async function held(r: Rig): Promise<void> {
  history(r, [...QUIET, 2.64], W0 + BAR);
  await autoHolding(r);
  r.clock.now = W0 + LAG;
  await until(() => asked(r) === 1, "the first read");
  await settle();
}

/** TWS's candles with these after the trade's start, the last of them just ended, and the one forming after it (by default at that last close). */
function candlesNow(r: Rig, since: Spec[], forming?: Spec): void {
  const lastOne = since[since.length - 1];
  const next: Spec = forming ?? (typeof lastOne === "number" ? lastOne : (lastOne?.[0] ?? 2.64));
  history(r, [...QUIET, ...since, next], W0 + (since.length + 1) * BAR);
}

/** …and the clock 3 s after that last candle's end: the read. */
function candleEnds(r: Rig, since: Spec[], forming?: Spec): void {
  candlesNow(r, since, forming);
  r.clock.now = W0 + since.length * BAR + LAG;
}

// ------------------------------------------------------------------ the rule

test("cut: the candles from a first one on: the last finished one's close, and the highest high with the forming one counted", () => {
  const all = bars([2.5, 2.54, [2.6, 2.7], [2.55, 2.62], [2.5, 2.58]], W0 + 3 * BAR);
  const t0 = W0 / 1000;
  // The first candle is the one that holds this moment, 100 s into [W0, W0 + 3 min): it counts whole, the two before it do not.
  const from = W0 + 100_000;
  // Inside that candle nothing has finished; its high so far is already the trade's best.
  assert.deepEqual(cutAt(all.slice(0, 3), W0 + BAR - 1, from), { last: null, best: 2.7, bestT: t0, candles: 0 });
  assert.deepEqual(cutAt(all.slice(0, 3), W0 + BAR, from), { last: { t: t0, close: 2.6 }, best: 2.7, bestT: t0, candles: 1 });
  // The candle still forming is not the last finished one, and its high counts.
  assert.deepEqual(cutAt([...all.slice(0, 3), ...bars([[2.56, 2.8]], W0 + 2 * BAR)], W0 + BAR + 60_000, from), {
    last: { t: t0, close: 2.6 },
    best: 2.8,
    bestT: t0 + BAND_BAR_SEC,
    candles: 1,
  });
  assert.deepEqual(cutAt(all, W0 + 3 * BAR, from), { last: { t: t0 + 2 * BAND_BAR_SEC, close: 2.5 }, best: 2.7, bestT: t0, candles: 3 });
  // From the next candle on: the 2.70 came before it.
  assert.deepEqual(cutAt(all, W0 + 3 * BAR, W0 + BAR + 1), { last: { t: t0 + 2 * BAND_BAR_SEC, close: 2.5 }, best: 2.62, bestT: t0 + BAND_BAR_SEC, candles: 2 });
  // No candle from there on, and a price that is no price.
  assert.equal(cutAt([], W0 + BAR, from), null);
  assert.equal(cutAt(all.slice(0, 2), W0 + BAR, from), null);
  assert.equal(cutAt([{ t: t0, o: 0, h: 0, l: 0, c: 0, v: 0, n: 0 }], W0 + BAR, from), null);
  const levels = cutLevels(2.64, 3, 3);
  assert.ok(Math.abs(levels.under - 2.5608) < 1e-9 && Math.abs(levels.up - 2.7192) < 1e-9);
});

test("cut: off (the default) nothing is read for it and nothing is sold", async (t) => {
  const r = await cutting(t, { config: (c) => (c.auto.earlyCut = "off") });
  history(r, [...QUIET, 2.64], W0 + BAR);
  await autoHolding(r);
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  candleEnds(r, [[2.55, 2.66]]);
  await settle();
  assert.equal(asked(r), 0);
  assert.deepEqual(cutLines(r), []);
  assert.deepEqual(changes(r.world.current), []);
  assert.equal(order(r).watch, null);
});

test("cut: the buy's own candle closes 3.4% under the buy and the trade was never 3% up: everything is sold at the bid, and the sell follows the bid down", async (t) => {
  const r = await cutting(t);
  await held(r);
  assert.deepEqual(cutLines(r), []);
  assert.deepEqual(r.journal.ofType("auto_watch")[0]?.["cut"], { mode: "sell", under_pct: 3, up_pct: 3, from: "fill" });

  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  candleEnds(r, [[2.55, 2.66]]);
  await until(() => changes(r.world.current).length === 1, "the sell");
  // Through the take-profit order, moved to the bid less 2%; the stop, far under it, still stands.
  assert.deepEqual(changes(r.world.current)[0], [1001, 150, 2.49, undefined]);
  assert.deepEqual(r.world.current.callsOf("cancelOrder"), []);
  assert.equal(order(r).watch?.state, "cut");
  assert.equal(asked(r), 2);
  const candle = r.journal.ofType("auto_cut")[0];
  assert.deepEqual(
    [candle?.["what"], candle?.["candle"], candle?.["close"], candle?.["close_pct"], candle?.["best"], candle?.["best_pct"], candle?.["candles"], candle?.["sign"]],
    ["candle", new Date(W0).toISOString(), 2.55, -3.41, 2.66, 0.76, 1, true],
  );
  const cut = r.journal.ofType("auto_watch").find((one) => one["what"] === "cut");
  assert.deepEqual([cut?.["candle"], cut?.["close"], cut?.["close_pct"], cut?.["cost"], cut?.["bid"], cut?.["held"]], [new Date(W0).toISOString(), 2.55, -3.41, 2.64, 2.55, 150]);
  const sell = r.journal.ofType("auto_sell")[0];
  assert.deepEqual([sell?.["why"], sell?.["qty"], sell?.["limit"], sell?.["via"]], ["cut", 150, 2.49, "take_profit"]);
  assert.ok(r.said.some((one) => /the 3-minute candle closed at 2\.55 \(-3\.41% from the buy at 2\.64\) and the trade has never been 3% up \(its best 0\.76%\): the trade is sold/.test(one)));

  // The bid falls away before it fills: the sell follows it down, as the stop's sell does.
  quote(r, "bid", 2.45);
  r.clock.now += 1000;
  await until(() => changes(r.world.current).length === 2, "the sell moved down");
  assert.deepEqual(changes(r.world.current)[1], [1001, 150, 2.4, undefined]);

  const ib = r.world.current;
  r.world.positions.set(111, 0);
  ib.emit("execDetails", -1, { symbol: "ABCD" }, { orderId: 1001, execId: "x1", shares: 150, price: 2.45, cumQty: 150, avgPrice: 2.45, time: "20261125 04:33:10" });
  ib.emit("orderStatus", 1001, "Filled", 150, 0, 2.45);
  assert.deepEqual(r.watch.watching(), []);
  assert.deepEqual(watchLines(r), ["watching", "cut", "flat"]);
  assert.equal(r.world.allPlaced().length, 3);
});

test("cut: a close not yet 3% under is no sign; a later candle's is, while the trade has still never been up", async (t) => {
  const r = await cutting(t);
  await held(r);
  quote(r, "bid", 2.57);
  quote(r, "last", 2.57);
  candleEnds(r, [[2.57, 2.66]]);
  await until(() => cutLines(r).length === 1, "the first candle judged");
  await settle();
  assert.deepEqual([r.journal.ofType("auto_cut")[0]?.["close_pct"], r.journal.ofType("auto_cut")[0]?.["sign"]], [-2.65, false]);
  assert.deepEqual(changes(r.world.current), []);
  assert.equal(order(r).watch, null);

  quote(r, "bid", 2.54);
  quote(r, "last", 2.54);
  candleEnds(r, [[2.57, 2.66], [2.54, 2.6]]);
  await until(() => changes(r.world.current).length === 1, "the sell");
  assert.deepEqual(changes(r.world.current)[0], [1001, 150, 2.48, undefined]);
  assert.deepEqual([r.journal.ofType("auto_cut")[1]?.["candles"], r.journal.ofType("auto_cut")[1]?.["sign"]], [2, true]);
  assert.equal(order(r).watch?.state, "cut");
});

test("cut: a trade that has been 3% up has worked: a close far under the buy later is the stop's business, and the candles are read no more", async (t) => {
  const r = await cutting(t);
  await held(r);
  quote(r, "bid", 2.66);
  quote(r, "last", 2.66);
  candleEnds(r, [[2.66, 2.72]]);
  await until(() => cutLines(r).length === 1, "worked");
  const worked = r.journal.ofType("auto_cut")[0];
  assert.deepEqual([worked?.["what"], worked?.["best"], worked?.["best_pct"], worked?.["best_candle"]], ["worked", 2.72, 3.03, new Date(W0).toISOString()]);
  assert.equal(asked(r), 2);

  quote(r, "bid", 2.5);
  quote(r, "last", 2.5);
  candleEnds(r, [[2.66, 2.72], [2.5, 2.66]]);
  await settle();
  assert.equal(asked(r), 2);
  assert.deepEqual(cutLines(r), ["worked"]);
  assert.deepEqual(changes(r.world.current), []);
  assert.equal(order(r).watch, null);
});

test("cut: a trade the quote stream showed 3% up has worked too, whatever TWS's candles hold", async (t) => {
  const r = await cutting(t);
  await held(r);
  quote(r, "last", 2.73);
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  candleEnds(r, [[2.55, 2.66]]);
  await until(() => cutLines(r).length === 1, "worked");
  await settle();
  assert.deepEqual([r.journal.ofType("auto_cut")[0]?.["what"], r.journal.ofType("auto_cut")[0]?.["best"], r.journal.ofType("auto_cut")[0]?.["best_candle"]], ["worked", 2.73, null]);
  assert.deepEqual(changes(r.world.current), []);
});

test('cut: "watch" writes down what it would have sold, once, and sells nothing; the stop works as it always did', async (t) => {
  const r = await cutting(t, { config: (c) => (c.auto.earlyCut = "watch"), world: confirmsCancels });
  await held(r);
  assert.equal((r.journal.ofType("auto_watch")[0]?.["cut"] as { mode?: string } | undefined)?.mode, "watch");
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  candleEnds(r, [[2.55, 2.66]]);
  await until(() => cutLines(r).includes("would_sell"), "the line");
  await settle();
  assert.deepEqual(cutLines(r), ["candle", "would_sell"]);
  const would = r.journal.ofType("auto_cut")[1];
  assert.deepEqual(
    [would?.["candle"], would?.["close"], would?.["close_pct"], would?.["best_pct"], would?.["bid"], would?.["bid_pct"], would?.["held"]],
    [new Date(W0).toISOString(), 2.55, -3.41, 0.76, 2.55, -3.41, 150],
  );
  assert.ok(r.said.some((one) => /\(the cut, watching only\): the 3-minute candle closed at 2\.55 .* it would be sold now, the bid 2\.55/.test(one)));
  assert.deepEqual(changes(r.world.current), []);
  assert.deepEqual(r.world.current.callsOf("cancelOrder"), []);
  assert.equal(order(r).watch, null);
  assert.deepEqual(watchLines(r), ["watching"]);

  // The next candle is lower still: no second line, and no more reads.
  quote(r, "bid", 2.5);
  quote(r, "last", 2.5);
  candleEnds(r, [[2.55, 2.66], [2.5, 2.56]]);
  await settle();
  assert.equal(asked(r), 2);
  assert.deepEqual(cutLines(r), ["candle", "would_sell"]);
  assert.deepEqual(changes(r.world.current), []);

  // The price goes through the stop: the stop's own rule, as without the cut.
  quote(r, "bid", 2.3);
  quote(r, "last", 2.3);
  await until(() => order(r).watch?.state === "stop_due", "the stop due");
});

test("cut: with the band's rule on too, one request to TWS after each candle's end serves both", async (t) => {
  const r = await cutting(t, { config: (c) => (c.auto.runOverBand = true) });
  await held(r);
  assert.equal(asked(r), 1);
  assert.equal(r.journal.ofType("auto_band").length, 1);
  quote(r, "bid", 2.57);
  quote(r, "last", 2.57);
  candleEnds(r, [[2.57, 2.66]]);
  await until(() => cutLines(r).length === 1 && r.journal.ofType("auto_band").length === 2, "both read");
  await settle();
  assert.equal(asked(r), 2);
  assert.equal(r.journal.ofType("auto_band")[1]?.["close"], 2.57);

  quote(r, "bid", 2.54);
  quote(r, "last", 2.54);
  candleEnds(r, [[2.57, 2.66], [2.54, 2.6]]);
  await until(() => order(r).watch?.state === "cut", "the cut");
  await settle();
  assert.equal(asked(r), 3);
  assert.deepEqual(changes(r.world.current), [[1001, 150, 2.48, undefined]]);
  assert.equal(order(r).run, null);
});

test("cut: with the sell's own limit at or under the stop, the stop is taken out first: one sell order at a time", async (t) => {
  const r = await cutting(t, { world: confirmsCancels });
  await held(r);
  // The candle closes 9% under the buy with the bid at 2.40: a sell 2% under it is 2.35, under the stop at 2.36.
  quote(r, "bid", 2.4);
  quote(r, "last", 2.4);
  candleEnds(r, [[2.4, 2.66]]);
  await until(() => changes(r.world.current).length === 1, "the sell");
  assert.deepEqual(r.world.current.callsOf("cancelOrder").map((call) => call.args[0]), [1002]);
  assert.deepEqual(changes(r.world.current)[0], [1001, 150, 2.35, undefined]);
  const calls = r.world.current.calls.map((call) => call.name);
  assert.ok(calls.lastIndexOf("cancelOrder") < calls.lastIndexOf("modifyOrder"));
  assert.equal(order(r).legs.stop?.status, "Cancelled");
  assert.equal(order(r).watch?.state, "cut");
});

test("cut: with the stop due at the candle's end, the stop's own sell goes, not the cut's", async (t) => {
  const r = await cutting(t, { world: confirmsCancels });
  await held(r);
  quote(r, "bid", 2.34);
  quote(r, "last", 2.34);
  candleEnds(r, [[2.34, 2.66]]);
  await until(() => order(r).watch?.state === "stop_due", "the stop due");
  await until(() => r.journal.ofType("auto_sell").length >= 1, "its sell");
  assert.equal(r.journal.ofType("auto_sell")[0]?.["why"], "stop_due");
  assert.ok(!watchLines(r).includes("cut"));
});

test("cut: an exit moved by hand in TWS makes the trade the operator's: the sign is written down and nothing is sold", async (t) => {
  const stop = await cutting(t);
  await held(stop);
  stop.world.current.reports(1002, { auxPrice: 2.45, lmtPrice: 2.4 });
  await until(() => order(stop).sent.stop === 2.45, "the stop moved by hand");
  quote(stop, "bid", 2.55);
  quote(stop, "last", 2.55);
  candleEnds(stop, [[2.55, 2.66]]);
  await until(() => cutLines(stop).includes("left"), "left alone");
  await settle();
  assert.deepEqual(stop.journal.ofType("auto_cut").map((line) => [line["what"], line["why"]]), [["candle", undefined], ["left", "its stop is not as it was placed"]]);
  assert.deepEqual(changes(stop.world.current), []);
  assert.equal(order(stop).watch, null);

  const target = await cutting(t);
  await held(target);
  target.world.current.reports(1001, { lmtPrice: 3 });
  await until(() => order(target).sent.take_profit === 3, "the take-profit moved by hand");
  quote(target, "bid", 2.55);
  quote(target, "last", 2.55);
  candleEnds(target, [[2.55, 2.66]]);
  await until(() => cutLines(target).includes("left"), "left alone");
  await settle();
  assert.equal(target.journal.ofType("auto_cut")[1]?.["why"], "its take-profit is not as it was placed");
  assert.deepEqual(changes(target.world.current), []);
});

test("cut: TWS's history running behind is asked once more 20 s later, only while the price stands under the cut's close", async (t) => {
  const r = await cutting(t);
  await held(r);
  // Three seconds after the buy's candle ended TWS's history still ends with the candle before it.
  history(r, QUIET, W0);
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  r.clock.now = W0 + BAR + LAG;
  await until(() => asked(r) === 2, "the read after the candle's end");
  await settle();
  assert.deepEqual(cutLines(r), []);
  r.clock.now = W0 + BAR + LAG + 19_000;
  await settle();
  assert.equal(asked(r), 2);
  // Twenty seconds on it has the candle: cut. One more read, no third.
  candlesNow(r, [[2.55, 2.66]]);
  r.clock.now = W0 + BAR + LAG + 20_000;
  await until(() => order(r).watch?.state === "cut", "the cut");
  assert.equal(asked(r), 3);

  // With the bid over that close there is nothing to ask again for.
  const calm = await cutting(t);
  await held(calm);
  history(calm, QUIET, W0);
  quote(calm, "bid", 2.62);
  quote(calm, "last", 2.62);
  calm.clock.now = W0 + BAR + LAG;
  await until(() => asked(calm) === 2, "the read after the candle's end");
  calm.clock.now = W0 + BAR + LAG + 25_000;
  await settle();
  assert.equal(asked(calm), 2);
});

test("cut: candles TWS does not give are asked for again 10 s later; the failure is one line", async (t) => {
  const r = await cutting(t);
  await held(r);
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  r.world.history.delete("ABCD");
  r.world.historyError.set("ABCD", { code: 162, message: "HMDS query returned no data" });
  r.clock.now = W0 + BAR + LAG;
  await until(() => r.journal.ofType("auto_cut_failed").length === 1, "the failure");
  await settle();
  assert.equal(asked(r), 2);
  r.world.historyError.delete("ABCD");
  history(r, [...QUIET, [2.55, 2.66]], W0 + BAR);
  r.clock.now += 9000;
  await settle();
  assert.equal(asked(r), 2);
  r.clock.now += 1500;
  await until(() => order(r).watch?.state === "cut", "the cut");
  assert.equal(asked(r), 3);
  assert.equal(r.journal.ofType("auto_cut_failed").length, 1);
});

// ------------------------------------------- what an independent review found (2026-12-08)

test("cut: a candle TWS gives a candle late is not judged then: only the one that has just ended is", async (t) => {
  const r = await cutting(t);
  await held(r);
  // The buy's candle closed at 2.55, but 3 s after its end TWS's history does not hold it, and the
  // bid has bounced over the cut's close: no second read.
  history(r, QUIET, W0);
  quote(r, "bid", 2.62);
  quote(r, "last", 2.62);
  r.clock.now = W0 + BAR + LAG;
  await until(() => asked(r) === 2, "the read after the first candle's end");
  await settle();
  // After the next candle's end the answer holds the first candle and not the one that just ended
  // (behind again, or no trade in it): the first candle's close is three minutes old.
  history(r, [...QUIET, [2.55, 2.66]], W0 + BAR);
  r.clock.now = W0 + 2 * BAR + LAG;
  await until(() => asked(r) === 3, "the read after the second candle's end");
  await settle();
  assert.deepEqual(cutLines(r), []);
  assert.deepEqual(changes(r.world.current), []);
  assert.equal(order(r).watch, null);
});

test("cut: a close is news for 45 s: a candle whose read comes later than that is let go", async (t) => {
  const r = await cutting(t);
  await held(r);
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  // TWS gives no candles for 50 s after the candle's end (the read is asked again every 10 s)…
  r.world.history.delete("ABCD");
  r.world.historyError.set("ABCD", { code: 162, message: "HMDS query returned no data" });
  r.clock.now = W0 + BAR + LAG;
  await until(() => asked(r) === 2, "the read that fails");
  await settle();
  // …and then has the candle, closed 3.4% under the buy: too late for it.
  r.world.historyError.delete("ABCD");
  candlesNow(r, [[2.55, 2.66]]);
  r.clock.now = W0 + BAR + 50_000;
  await until(() => asked(r) === 3, "the read that works");
  await settle();
  assert.deepEqual(cutLines(r), []);
  assert.deepEqual(changes(r.world.current), []);
  // The next candle, read in time, is judged as any other.
  quote(r, "bid", 2.54);
  quote(r, "last", 2.54);
  candleEnds(r, [[2.55, 2.66], [2.54, 2.6]]);
  await until(() => order(r).watch?.state === "cut", "the cut");
  assert.equal(r.journal.ofType("auto_cut")[0]?.["candle"], new Date(W0 + BAR).toISOString());
});

test("cut: the 45 s are counted to the moment the candle is judged: an answer that comes 44 s after the candle's end is in time, one at 46 s is not", async (t) => {
  for (const [lateMs, cut] of [[44_000, true], [46_000, false]] as const) {
    const r = await cutting(t);
    await held(r);
    quote(r, "bid", 2.55);
    quote(r, "last", 2.55);
    // TWS is slow: the watch asks 3 s after the candle's end, and the answer is given by hand.
    r.world.history.delete("ABCD");
    r.clock.now = W0 + BAR + LAG;
    await until(() => asked(r) === 2, "asked");
    await settle();
    r.clock.now = W0 + BAR + lateMs;
    const reqId = r.world.current.callsOf("reqHistoricalData")[1]?.args[0] as number;
    for (const bar of bars([...QUIET, [2.55, 2.66], 2.55], W0 + 2 * BAR)) r.world.current.emit("historicalData", reqId, String(bar.t), bar.o, bar.h, bar.l, bar.c, bar.v, bar.n, bar.c, false);
    r.world.current.emit("historicalData", reqId, "finished-0-0", -1, -1, -1, -1, -1, -1, -1, false);
    await settle();
    assert.equal(order(r).watch?.state ?? null, cut ? "cut" : null, `${lateMs} ms`);
    assert.deepEqual(cutLines(r), cut ? ["candle"] : [], `${lateMs} ms`);
  }
});

test("cut: the candle before the buy filled is not the trade's: its close is never judged, and a spike in it that the buy did not fill on is not the trade having worked", async (t) => {
  const r = await cutting(t, { now: W0 - 60_000 });
  // Placed a minute before W0 (trigger 2.63, limit 2.66). In that candle the price jumps through both to 2.80
  // with no fill and closes at 2.50, 5% under what the shares will cost; the buy fills at 2.64 a second after W0.
  history(r, [...QUIET, [2.5, 2.8], 2.64], W0 + BAR);
  const record = await r.bridge.autoOrder(autoBuyNow(r));
  taken(r, record.order_id);
  r.clock.now = W0 + 1000;
  boughtAll(r, record.order_id);
  assert.equal((r.journal.ofType("auto_watch")[0]?.["cut"] as { from?: string } | undefined)?.from, "fill");
  quote(r, "bid", 2.63);
  quote(r, "last", 2.64);
  r.clock.now = W0 + LAG;
  await until(() => asked(r) === 1, "the first read");
  await settle();
  // The candle that ended at W0 closed 5% under: it ended before the fill, and is not judged.
  assert.deepEqual(cutLines(r), []);
  assert.deepEqual(changes(r.world.current), []);
  assert.equal(order(r).watch, null);

  // The buy's own candle closes 3.4% under: the 2.80 before the fill does not make the trade one that worked.
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  history(r, [...QUIET, [2.5, 2.8], [2.55, 2.66], 2.55], W0 + 2 * BAR);
  r.clock.now = W0 + BAR + LAG;
  await until(() => order(r).watch?.state === "cut", "the cut");
  assert.deepEqual(cutLines(r), ["candle"]);
  assert.deepEqual([r.journal.ofType("auto_cut")[0]?.["best"], r.journal.ofType("auto_cut")[0]?.["candles"]], [2.66, 1]);
});

test("cut: a buy that filled while TWS had lost IB's servers was not heard as it came: its candles count from the one it was placed in", async (t) => {
  const r = await cutting(t, { now: W0 - 60_000 });
  history(r, [...QUIET, [2.5, 2.8], 2.64], W0 + BAR);
  const record = await r.bridge.autoOrder(autoBuyNow(r));
  taken(r, record.order_id);
  // TWS loses IB's servers for a while and has them back; the fill is reported after that.
  r.world.current.emit("info", "Connectivity between IB and Trader Workstation has been lost.", 1100);
  r.world.current.emit("info", "Connectivity restored - data maintained.", 1102);
  r.clock.now = W0 + 1000;
  boughtAll(r, record.order_id);
  assert.equal((r.journal.ofType("auto_watch")[0]?.["cut"] as { from?: string } | undefined)?.from, "placed");
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  history(r, [...QUIET, [2.5, 2.8], [2.55, 2.66], 2.55], W0 + 2 * BAR);
  r.clock.now = W0 + BAR + LAG;
  await until(() => cutLines(r).includes("worked"), "worked");
  await settle();
  // When the fill really came is not known, so the 2.80 counts: the trade is left to its stop.
  assert.deepEqual([r.journal.ofType("auto_cut")[0]?.["best"], r.journal.ofType("auto_cut")[0]?.["best_candle"]], [2.8, new Date(W0 - BAR).toISOString()]);
  assert.deepEqual(changes(r.world.current), []);
  assert.equal(order(r).watch, null);
});

test("cut: a buy that filled while TWS was away is not cut for what it did before the helper heard of it: its candles count from the one it was placed in", async (t) => {
  const r = await cutting(t);
  history(r, [...QUIET, 2.64], W0 + BAR);
  const record = await r.bridge.autoOrder(autoBuyNow(r));
  taken(r, record.order_id);
  r.clock.now += 1000;
  r.world.mode = "refuse";
  r.world.drop();
  await until(() => !r.link.isReady(), "TWS gone");
  // While it is away the buy fills in the candle [W0, W0 + 3 min), 2.80 trades (+6%), and the price comes back.
  r.clock.now = W0 + BAR + 30_000;
  r.world.mode = "accept";
  await until(() => r.link.isReady(), "TWS back");
  r.world.positions.set(111, 150);
  fill(r.world.current, 1000, "b1", 150, 2.64, 150);
  await until(() => r.watch.watching().length === 1, "watched");
  assert.equal((r.journal.ofType("auto_watch")[0]?.["cut"] as { from?: string } | undefined)?.from, "placed");
  r.world.current.emit("orderStatus", 1000, "Filled", 150, 0, 2.64);
  r.world.current.emit("orderStatus", 1001, "Submitted", 0, 150, 0);
  r.world.current.emit("orderStatus", 1002, "PreSubmitted", 0, 150, 0);
  quote(r, "bid", 2.56);
  quote(r, "last", 2.56);
  // The candle the helper came back in closes 3.4% under the buy: but the one before it had the +6%.
  candleEnds(r, [[2.6, 2.8], [2.55, 2.6]]);
  await until(() => cutLines(r).includes("worked"), "worked");
  await settle();
  assert.deepEqual(cutLines(r), ["worked"]);
  assert.deepEqual(changes(r.world.current), []);
  assert.equal(order(r).watch, null);
});

test("cut: a restart: the candle that ended before it is not judged, a high in the candle still forming counts, and the next candle is judged as any other", async (t) => {
  const dir = tempDir(t, "cut-restart");
  let current: Rig | undefined;
  const journalOf = (): FileJournal => new FileJournal(dir, () => current?.clock.now ?? W0, [TOKEN]);
  const day = (): ReturnType<FileJournal["readDay"]> => journalOf().readDay("2026-11-25");
  const cutOf = (): unknown[] => day().filter((line) => line["type"] === "auto_cut").map((line) => line["what"]);
  const a = await cutting(t, { journal: journalOf() });
  current = a;
  history(a, [...QUIET, 2.64], W0 + BAR);
  await autoHolding(a);
  a.watch.close();
  a.link.stop();

  // The helper is down while the buy's candle closes at 2.55 (3.4% under), and starts again 10 s after its end.
  const world = (specs: Spec[], endMs: number) => (w: FakeTws): void => {
    for (const id of [1000, 1001, 1002]) w.orderIds.add(id);
    w.positions.set(111, 150);
    w.history.set("ABCD", bars(specs, endMs));
  };
  const b = await cutting(t, { journal: journalOf(), now: W0 + BAR + 10_000, world: world([...QUIET, [2.55, 2.66], 2.56], W0 + 2 * BAR) });
  current = b;
  assert.deepEqual(b.watch.watching(), [1000]);
  const taking = day().filter((line) => line["type"] === "auto_watch" && line["what"] === "watching");
  assert.deepEqual([taking.length, (taking[1]?.["cut"] as { from?: string } | undefined)?.from], [2, "placed"]);
  quote(b, "bid", 2.56);
  quote(b, "last", 2.56);
  await until(() => asked(b) === 1, "the read after the start");
  await settle();
  assert.deepEqual(cutOf(), []);
  assert.deepEqual(changes(b.world.current), []);
  // The first candle to finish after the start closes under too, and is judged: cut.
  quote(b, "bid", 2.54);
  quote(b, "last", 2.54);
  b.world.history.set("ABCD", bars([...QUIET, [2.55, 2.66], [2.54, 2.6], 2.54], W0 + 3 * BAR));
  b.clock.now = W0 + 2 * BAR + LAG;
  await until(() => b.world.current.modified().length === 1, "the sell");
  assert.deepEqual(changes(b.world.current), [[1001, 150, 2.48, undefined]]);
  assert.equal(order(b).watch?.state, "cut");
  b.watch.close();
  b.link.stop();

  // Another day's trade, the same way; but the candle forming at the start has had 2.80 (+6%) in it.
  const dir2 = tempDir(t, "cut-restart-up");
  const journal2 = (): FileJournal => new FileJournal(dir2, () => current?.clock.now ?? W0, [TOKEN]);
  const c = await cutting(t, { journal: journal2() });
  current = c;
  history(c, [...QUIET, 2.64], W0 + BAR);
  await autoHolding(c);
  c.watch.close();
  c.link.stop();
  const d = await cutting(t, { journal: journal2(), now: W0 + BAR + 60_000, world: world([...QUIET, [2.55, 2.66], [2.56, 2.8]], W0 + 2 * BAR) });
  current = d;
  quote(d, "bid", 2.56);
  quote(d, "last", 2.56);
  const worked = (): boolean => journal2().readDay("2026-11-25").some((line) => line["type"] === "auto_cut" && line["what"] === "worked");
  await until(worked, "worked, by the candle still forming");
  // A candle that closes far under the buy afterwards sells nothing.
  quote(d, "bid", 2.5);
  quote(d, "last", 2.5);
  d.world.history.set("ABCD", bars([...QUIET, [2.55, 2.66], [2.5, 2.8], 2.5], W0 + 3 * BAR));
  d.clock.now = W0 + 2 * BAR + LAG;
  await settle();
  assert.deepEqual(changes(d.world.current), []);
});

test("cut: a buy still working for a part of its shares is left to its stop until it is over", async (t) => {
  const r = await cutting(t, { world: confirmsCancels });
  history(r, [...QUIET, 2.64], W0 + BAR);
  const record = await r.bridge.autoOrder(autoBuyNow(r));
  taken(r, record.order_id);
  r.clock.now += 1000;
  boughtPart(r, record.order_id, 60);
  await until(() => r.watch.watching().length === 1, "watched");
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  candleEnds(r, [[2.55, 2.66]]);
  await until(() => asked(r) >= 1, "read");
  await settle();
  assert.deepEqual(cutLines(r), []);
  assert.deepEqual(changes(r.world.current), []);
  assert.deepEqual(r.world.current.callsOf("cancelOrder"), []);
  assert.equal(order(r).watch, null);
  // IB ends the rest of the buy 10 s after the candle's end: the buy is over, the close is still news, and the 60 are sold.
  r.clock.now = W0 + BAR + 10_000;
  r.world.current.emit("orderStatus", 1000, "Cancelled", 60, 90, 2.64);
  await until(() => order(r).watch?.state === "cut", "the cut");
  assert.deepEqual(cutLines(r), ["candle"]);
  await until(() => r.journal.ofType("auto_sell").length === 1, "the sell");
  assert.equal(r.journal.ofType("auto_sell")[0]?.["qty"], 60);
});

test("cut: a BK's position is not the rule's", async (t) => {
  const r = await cutting(t);
  history(r, [...QUIET, 2.64], W0 + BAR);
  const record = await r.bridge.autoOrder(autoBuyNow(r));
  const live = r.bridge.allOrders().find((one) => one.order_id === record.order_id);
  assert.ok(live !== undefined);
  (live.asked as { stage: string | null }).stage = "back";
  taken(r, record.order_id);
  r.clock.now += 1000;
  boughtAll(r, record.order_id);
  await until(() => r.watch.watching().length === 1, "watched");
  assert.equal(r.journal.ofType("auto_watch")[0]?.["cut"], undefined);
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  candleEnds(r, [[2.55, 2.66]]);
  await settle();
  assert.equal(asked(r), 0);
  assert.deepEqual(changes(r.world.current), []);
});

test("cut: while a Sell the operator clicked is working, and once the bridge is stopping, the rule does nothing", async (t) => {
  const clicked = await cutting(t);
  await held(clicked);
  quote(clicked, "bid", 2.6);
  quote(clicked, "last", 2.6);
  // The operator's Sell: the take-profit order goes to the bid less 2% (2.54) and rests there as the bid falls away.
  assert.equal((await clicked.bridge.sell({ order_id: 1000 })).via, "take_profit");
  assert.deepEqual(changes(clicked.world.current), [[1001, 150, 2.54, undefined]]);
  quote(clicked, "bid", 2.5);
  quote(clicked, "last", 2.5);
  candleEnds(clicked, [[2.5, 2.66]]);
  await settle();
  assert.deepEqual(cutLines(clicked), []);
  assert.equal(changes(clicked.world.current).length, 1);
  assert.equal(order(clicked).watch, null);

  const stopping = await cutting(t);
  await held(stopping);
  assert.equal(await stopping.watch.putBack(), 0);
  quote(stopping, "bid", 2.55);
  quote(stopping, "last", 2.55);
  candleEnds(stopping, [[2.55, 2.66]]);
  await until(() => asked(stopping) === 2, "read");
  await settle();
  assert.deepEqual(cutLines(stopping), []);
  assert.deepEqual(changes(stopping.world.current), []);
});

test("cut: a stop that is gone, and a take-profit that has sold part, are exits not as they were placed", async (t) => {
  const gone = await cutting(t);
  await held(gone);
  gone.world.current.emit("orderStatus", 1002, "Cancelled", 0, 150, 0);
  quote(gone, "bid", 2.55);
  quote(gone, "last", 2.55);
  candleEnds(gone, [[2.55, 2.66]]);
  await until(() => cutLines(gone).includes("left"), "left alone");
  await settle();
  assert.equal(gone.journal.ofType("auto_cut")[1]?.["why"], "its stop is not as it was placed");
  assert.deepEqual(changes(gone.world.current), []);
  assert.equal(order(gone).watch, null);

  const part = await cutting(t);
  await held(part);
  const ib = part.world.current;
  part.world.positions.set(111, 100);
  fill(ib, 1001, "tp-part", 50, 3.16, 50);
  ib.emit("orderStatus", 1001, "Submitted", 50, 100, 3.16);
  quote(part, "bid", 2.55);
  quote(part, "last", 2.55);
  candleEnds(part, [[2.55, 2.66]]);
  await until(() => cutLines(part).includes("left"), "left alone");
  await settle();
  assert.equal(part.journal.ofType("auto_cut")[1]?.["why"], "its take-profit is not as it was placed");
  assert.deepEqual(changes(part.world.current), []);
  assert.equal(order(part).watch, null);
});

test("cut: a stop that comes due between the candles' answer and the look at it is the stop's: the cut does not take it", async (t) => {
  const r = await cutting(t, { world: confirmsCancels });
  await held(r);
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  // TWS is slow with this read: the watch asks, and the answer is given by hand below.
  r.world.history.delete("ABCD");
  r.clock.now = W0 + BAR + LAG;
  await until(() => asked(r) === 2, "asked");
  const reqId = r.world.current.callsOf("reqHistoricalData")[1]?.args[0] as number;
  for (const bar of bars([...QUIET, [2.34, 2.66], 2.34], W0 + 2 * BAR)) r.world.current.emit("historicalData", reqId, String(bar.t), bar.o, bar.h, bar.l, bar.c, bar.v, bar.n, bar.c, false);
  r.world.current.emit("historicalData", reqId, "finished-0-0", -1, -1, -1, -1, -1, -1, -1, false);
  // The answer is in (its promises have run), the look at it is a timer away: a trade under the stop comes first.
  for (let i = 0; i < 100; i += 1) await Promise.resolve();
  quote(r, "last", 2.34);
  quote(r, "bid", 2.34);
  await until(() => order(r).watch !== null, "something due");
  assert.equal(order(r).watch?.state, "stop_due");
  await settle();
  assert.ok(!watchLines(r).includes("cut"));
  assert.deepEqual(cutLines(r), []);
});

test("cut: the price falling through the stop while the cut's sell rests does not make it the stop's: it sells on, the stop taken out first", async (t) => {
  const r = await cutting(t, { world: confirmsCancels });
  await held(r);
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  candleEnds(r, [[2.55, 2.66]]);
  await until(() => changes(r.world.current).length === 1, "the sell");
  assert.deepEqual(r.world.current.callsOf("cancelOrder"), []);
  // The bid is gone before it fills, and the next trade is under the stop: TWS's stop triggers and sells 100 of 150.
  const ib = r.world.current;
  ib.emit("orderStatus", 1002, "Submitted", 0, 150, 0);
  r.world.positions.set(111, 50);
  fill(ib, 1002, "s1", 100, 2.35, 100);
  ib.emit("orderStatus", 1002, "Submitted", 100, 50, 2.35);
  quote(r, "last", 2.35);
  quote(r, "bid", 2.3);
  r.clock.now += 1000;
  await until(() => changes(ib).length === 2, "the sell moved");
  // The stop is cancelled, and confirmed, before the sell is moved; and only the 50 still held are sold.
  assert.deepEqual(ib.callsOf("cancelOrder").map((call) => call.args[0]), [1002]);
  assert.deepEqual(changes(ib)[1], [1001, 50, 2.25, undefined]);
  const calls = ib.calls.map((call) => call.name);
  assert.ok(calls.lastIndexOf("cancelOrder") < calls.lastIndexOf("modifyOrder"));
  assert.equal(order(r).watch?.state, "cut");
  assert.ok(!watchLines(r).includes("stop_due"));
});

test("cut: with a take-profit for a part of the shares both exits are taken out and one sell order sells everything", async (t) => {
  const r = await cutting(t, { world: confirmsCancels, config: (c) => (c.auto.takeProfitPortion = 0.5) });
  await held(r);
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  candleEnds(r, [[2.55, 2.66]]);
  await until(() => r.journal.ofType("auto_sell").length >= 1, "the sell");
  const ib = r.world.current;
  assert.deepEqual(ib.callsOf("cancelOrder").map((call) => call.args[0]).sort(), [1001, 1002]);
  const sell = r.journal.ofType("auto_sell")[0];
  assert.deepEqual([sell?.["why"], sell?.["qty"], sell?.["limit"], sell?.["via"]], ["cut", 150, 2.49, "new_order"]);
  assert.equal(order(r).watch?.state, "cut");
});

test("cut: TWS going away while the cut's sell rests: when it is back the selling goes on", async (t) => {
  const r = await cutting(t);
  await held(r);
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  candleEnds(r, [[2.55, 2.66]]);
  await until(() => changes(r.world.current).length === 1, "the sell");
  r.world.mode = "refuse";
  r.world.drop();
  await until(() => !r.link.isReady(), "TWS gone");
  r.clock.now += 5000;
  await settle();
  assert.equal(order(r).watch?.state, "cut");
  r.world.mode = "accept";
  await until(() => r.link.isReady() && r.world.streams().length === 1, "TWS back");
  quote(r, "bid", 2.45);
  r.clock.now += 1000;
  await until(() => r.world.current.modified().length === 1, "the sell moved, on the new connection");
  assert.deepEqual(changes(r.world.current), [[1001, 150, 2.4, undefined]]);
});

test('cut: "watch" beside the band\'s rule changes nothing of it: out of the way, kept, the stop up, sold at a close under the band', async (t) => {
  const r = await cutting(t, { config: (c) => ((c.auto.runOverBand = true), (c.auto.earlyCut = "watch")) });
  await held(r);
  quote(r, "bid", 2.9);
  quote(r, "last", 2.91);
  await until(() => order(r).run?.state === "open", "the take-profit out of the way");
  assert.deepEqual(changes(r.world.current), [[1001, 150, 5.26, undefined]]);
  assert.deepEqual(cutLines(r), ["worked"]);
  quote(r, "bid", 3.15);
  quote(r, "last", 3.17);
  await until(() => changes(r.world.current).length === 2, "the stop up");
  assert.deepEqual(changes(r.world.current)[1], [1002, 150, 2.8, 2.89]);
  // The candle it was kept in closes over its band; the next one under it: sold.
  candleEnds(r, [3.4]);
  await until(() => r.journal.ofType("auto_band").length === 2, "that candle's band");
  await settle();
  assert.equal(changes(r.world.current).length, 2);
  quote(r, "bid", 2.98);
  candleEnds(r, [3.4, 3.0]);
  await until(() => changes(r.world.current).length === 3, "the sell");
  assert.deepEqual(changes(r.world.current)[2], [1001, 150, 2.92, undefined]);
  assert.equal(order(r).watch?.state, "band_exit");
  // One request for a candle's end, and nothing of the cut's but that the trade worked.
  assert.equal(asked(r), 3);
  assert.deepEqual(cutLines(r), ["worked"]);
});

test("cut: with the band's rule on and TWS giving no candles, each retry is one request for both", async (t) => {
  const r = await cutting(t, { config: (c) => ((c.auto.runOverBand = true), (c.auto.earlyCut = "watch")) });
  await held(r);
  assert.equal(asked(r), 1);
  quote(r, "bid", 2.6);
  quote(r, "last", 2.6);
  r.world.history.delete("ABCD");
  r.world.historyError.set("ABCD", { code: 162, message: "HMDS query returned no data" });
  r.clock.now = W0 + BAR + LAG;
  await until(() => r.journal.ofType("auto_cut_failed").length === 1 && r.journal.ofType("auto_band_failed").length === 1, "both failed");
  await settle();
  assert.equal(asked(r), 2);
  r.clock.now += 10_500;
  await settle();
  assert.equal(asked(r), 3);
  r.world.historyError.delete("ABCD");
  candlesNow(r, [[2.6, 2.66]]);
  r.clock.now += 10_500;
  await until(() => cutLines(r).length === 1 && r.journal.ofType("auto_band").length === 2, "both read");
  await settle();
  assert.equal(asked(r), 4);
  assert.deepEqual(changes(r.world.current), []);
});

// ------------------------------------------- the band on other candles than the cut's (2026-12-08)

const TWO = 120_000;
const two = (closes: number[], endMs: number): Candle[] => closes.map((c, i) => ({ t: (endMs - (closes.length - i) * TWO) / 1000, o: c, h: c, l: c, c, v: 1000, n: 10 }));
const QUIET2 = Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? 2.5 : 2.54));
const sizesOf = (r: Rig): unknown[] => r.world.instances.flatMap((ib) => ib.callsOf("reqHistoricalData")).map((call) => call.args[4]);
const count = (r: Rig, size: string): number => sizesOf(r).filter((one) => one === size).length;

test("cut: with the band on 2-minute candles the cut asks for 3-minute ones of its own, and only while the price stands under its close", async (t) => {
  const r = await cutting(t, { config: (c) => ((c.auto.runOverBand = true), (c.auto.runBandMinutes = 2)) });
  r.world.history.set("ABCD|2 mins", two([...QUIET2, 2.64], W0 + TWO));
  r.world.history.set("ABCD|3 mins", bars([...QUIET, 2.64], W0 + BAR));
  await autoHolding(r);
  // The trade's start: the band asks; the cut has nothing to ask for.
  r.clock.now = W0 + LAG;
  await until(() => asked(r) === 1, "the band's read");
  await settle();
  assert.deepEqual(sizesOf(r), ["2 mins"]);
  // The buy's own 3-minute candle ends with the price over the cut's close: the cut still asks for nothing.
  quote(r, "bid", 2.62);
  quote(r, "last", 2.62);
  r.world.history.set("ABCD|2 mins", two([...QUIET2, 2.6, 2.62], W0 + 2 * TWO));
  r.clock.now = W0 + TWO + LAG;
  await until(() => asked(r) === 2, "the band's read");
  r.clock.now = W0 + BAR + LAG;
  await settle();
  assert.deepEqual(sizesOf(r), ["2 mins", "2 mins"]);
  assert.deepEqual(cutLines(r), []);
  // The next 3-minute candle ends 3.4% under the buy, the bid there too: the cut asks, and sells.
  r.clock.now = W0 + BAR + 60_000;
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  r.world.history.set("ABCD|3 mins", bars([...QUIET, [2.62, 2.66], [2.55, 2.63], 2.55], W0 + 3 * BAR));
  r.clock.now = W0 + 2 * BAR + LAG;
  await until(() => order(r).watch?.state === "cut", "the cut");
  assert.equal(count(r, "3 mins"), 1);
  assert.deepEqual(changes(r.world.current), [[1001, 150, 2.49, undefined]]);
  assert.equal(r.journal.ofType("auto_cut")[0]?.["candle"], new Date(W0 + BAR).toISOString());
});

test("cut: with the band on 2-minute candles a price that comes under the cut's close later than 45 s after a candle's end starts no request: there is nothing left to judge", async (t) => {
  const r = await cutting(t, { config: (c) => ((c.auto.runOverBand = true), (c.auto.runBandMinutes = 2)) });
  r.world.history.set("ABCD|2 mins", two([...QUIET2, 2.64], W0 + TWO));
  r.world.history.set("ABCD|3 mins", bars([...QUIET, [2.62, 2.66], 2.55], W0 + 2 * BAR));
  await autoHolding(r);
  quote(r, "bid", 2.62);
  quote(r, "last", 2.62);
  r.clock.now = W0 + BAR + LAG;
  await settle();
  assert.equal(count(r, "3 mins"), 0);
  // A minute into the next candle the bid falls under the cut's close.
  r.clock.now = W0 + BAR + 60_000;
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  await settle();
  assert.equal(count(r, "3 mins"), 0);
  // …but within the 45 s it would have asked: the same fall 30 s after the next candle's end.
  quote(r, "bid", 2.62);
  quote(r, "last", 2.62);
  r.clock.now = W0 + 2 * BAR + 30_000;
  await settle();
  assert.equal(count(r, "3 mins"), 0);
  quote(r, "bid", 2.55);
  quote(r, "last", 2.55);
  await until(() => count(r, "3 mins") === 1, "asked");
});

/** `n` positions bought a second after W0, each with its own candles, the bid and the last trade of each at `price`. */
async function several(t: TestContext, n: number, config: (c: Parameters<NonNullable<RigOptions["config"]>>[0]) => void, price = 2.55): Promise<CutRig> {
  const tickers = ["ABCD", "WXYZ", "QQQQ", "PENY", "EEEE"].slice(0, n);
  const conids = [111, 222, 333, 444, 601];
  const r = await cutting(t, { world: knowMoreTickers, config });
  for (const [i, ticker] of tickers.entries()) {
    // 3-minute candles that never close under the cut's close (2.60) and never show the trade 3% up: asked for again at every candle's end.
    r.world.history.set(`${ticker}|3 mins`, [...bars(QUIET, W0), ...Array.from({ length: 12 }, (_, k) => ({ t: (W0 + k * BAR) / 1000, o: 2.6, h: 2.66, l: 2.55, c: 2.6, v: 1000, n: 10 }))]);
    r.world.history.set(`${ticker}|2 mins`, [...two(QUIET2, W0), ...Array.from({ length: 18 }, (_, k) => ({ t: (W0 + k * TWO) / 1000, o: 2.6, h: 2.6, l: 2.6, c: 2.6, v: 1000, n: 10 }))]);
    r.clock.now = W0;
    await autoHolding(r, 2.64, { ticker });
    r.world.bids.set(ticker, price);
    r.world.tick(conids[i] as number, "bid", price);
    r.world.tick(conids[i] as number, "last", price);
  }
  await until(() => r.watch.watching().length === n, "all watched");
  return r;
}

/** The clock moved on in 5 s steps to `toMs`; → the clock's time at each step where the count of 3-minute requests rose. */
async function run(r: Rig, toMs: number): Promise<number[]> {
  const rose: number[] = [];
  let before = count(r, "3 mins");
  while (r.clock.now < toMs) {
    r.clock.now += 5000;
    await sleep(14);
    const now = count(r, "3 mins");
    if (now > before) rose.push(r.clock.now);
    before = now;
  }
  await settle();
  return rose;
}

test("cut: with the band on 2-minute candles its own requests are at most ten in ten minutes over all the positions: past that the candle is let go until the next one's end, and the band's reads go on", async (t) => {
  const r = await several(t, 5, (c) => ((c.auto.runOverBand = true), (c.auto.runBandMinutes = 2), (c.auto.earlyCut = "watch")));
  r.clock.now = W0 + LAG;
  const rose = await run(r, W0 + 16 * 60_000);
  // None at the trades' start (no candle of theirs has ended). Five at 3:03, five at 6:03; at 9:03 and 12:03 the ten
  // are spent and those candles are let go; at 15:03 the first five are over ten minutes old.
  assert.equal(count(r, "3 mins"), 15);
  for (const at of rose) {
    const sinceEnd = (at - W0) % BAR;
    assert.ok(sinceEnd >= LAG && sinceEnd <= 45_000, `asked ${sinceEnd} ms after a candle's end`);
  }
  assert.deepEqual([...new Set(rose.map((at) => Math.floor((at - W0) / BAR)))], [1, 2, 5]);
  // One line for a position when it is first held back.
  const busy = r.journal.ofType("auto_cut_failed").filter((line) => line["code"] === "busy");
  assert.equal(busy.length, 5);
  // The band read every position after every 2-minute candle's end all the while: the start and eight ends.
  assert.equal(count(r, "2 mins"), 5 * 9);
  assert.equal(r.journal.ofType("auto_band").length, 45);
  assert.deepEqual(r.world.allModified(), []);
});

test("cut: with the band on 3-minute candles the cut's reads are the band's own: five positions, no request more, and nothing held back", async (t) => {
  const r = await several(t, 5, (c) => ((c.auto.runOverBand = true), (c.auto.earlyCut = "watch")));
  r.clock.now = W0 + LAG;
  await run(r, W0 + 16 * 60_000);
  // The start and five candles' ends, once for each position.
  assert.equal(count(r, "3 mins"), 5 * 6);
  assert.equal(sizesOf(r).length, 30);
  assert.equal(r.journal.ofType("auto_band").length, 30);
  assert.equal(r.journal.ofType("auto_cut").filter((line) => line["what"] === "candle").length, 5 * 5);
  assert.deepEqual(r.journal.ofType("auto_cut_failed"), []);
});

test("cut: with the band's rule off the cut reads after every candle's end for every position, as it did before the band's candles were a setting", async (t) => {
  const r = await several(t, 5, (c) => (c.auto.earlyCut = "watch"), 2.62);
  r.clock.now = W0 + LAG;
  await run(r, W0 + 16 * 60_000);
  assert.equal(count(r, "3 mins"), 5 * 6);
  assert.equal(r.journal.ofType("auto_cut").filter((line) => line["what"] === "candle").length, 5 * 5);
  assert.deepEqual(r.journal.ofType("auto_cut_failed"), []);
});
