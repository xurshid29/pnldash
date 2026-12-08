import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { BAND_BAR_SEC, BAND_LENGTH, bandAt } from "../src/band.js";
import { FileJournal } from "../src/journal.js";
import type { Candle } from "../src/link.js";
import { ExitWatch } from "../src/watch.js";
import { sleep, until } from "./fake-tws.js";
import type { FakeTws } from "./fake-tws.js";
import { buy, refuses, rig, TOKEN } from "./harness.js";
import type { Rig, RigOptions } from "./harness.js";
import { answering, autoHolding, both, changes, confirmsCancels, halfSold, soldAtTarget, taken, tempDir, W0 } from "./scenes.js";

// The take-profit left open while the price runs over the Bollinger band (`auto.runOverBand`,
// 2026-12-06; src/band.ts, src/watch.ts "the take-profit left open over the band"). The operator:
// "when price reaches the 20% and above the bb upper row, we move stoploss … and keep running",
// "lets build it with +10%".
//
// The trade, as in the other exit tests: alert 2.50 → 150 ABCD bought at 2.64, the buy's trigger
// 2.63; take-profit 3.16 (+20% of the trigger) for all 150 (1001); stop 2.36 / 2.28 (1002). The
// rule's prices from that trigger: a kept trade's stop 2.89 (+10%, down to the cent; its limit
// 2.80, 3% under), the far take-profit 5.26 (+100%). A sell's limit is the bid less 2%, down.
// The take-profit is moved out of the way only once the bid has come up to that 2.89.
//
// W0 is 04:30:00 New York, the end of a 3-minute candle. The band is read 3 s after a candle's end,
// so the trades here begin at W0 + 3 s (`held`).

const BAR = BAND_BAR_SEC * 1000;
const LAG = 3000;
const TP_GRACE = 30;
const STOP_GRACE = 20;
const RESELL = 40;
const SETTLE = 70;

/** A quiet stock: the band's upper line stands near 2.56, far under the take-profit's 3.16. */
const QUIET = Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? 2.5 : 2.54));
/** A wild one: the upper line stands over 4, above the take-profit. */
const WILD = Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? 2.0 : 3.4));

/** 3-minute candles, one for each close, the last of them ending at `endMs`. */
function bars(closes: number[], endMs: number): Candle[] {
  return closes.map((c, i) => ({ t: (endMs - (closes.length - i) * BAR) / 1000, o: c, h: c, l: c, c, v: 1000, n: 10 }));
}

interface BandRig extends Rig {
  watch: ExitWatch;
}

/** A rig with the exit watch over it: the plain bracket (the take-profit sells everything), the rule on, TWS answering every change. */
async function banded(t: TestContext, options: RigOptions = {}): Promise<BandRig> {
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
      c.auto.runOverBand = true;
      c.auto.tpGraceMs = TP_GRACE;
      c.auto.stopGraceMs = STOP_GRACE;
      c.auto.resellMs = RESELL;
      options.config?.(c);
    },
  });
  const watch = new ExitWatch({
    auto: r.config.auto,
    bridge: r.bridge,
    link: r.link,
    // the bridge's own log, as in main.ts: a restart reads the day's lines back from it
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

function history(r: Rig, closes: number[], endMs: number): void {
  r.world.history.set("ABCD", bars(closes, endMs));
}

function settle(): Promise<void> {
  return sleep(SETTLE);
}

/** The automation's trade, held from W0 + 3 s: the first moment the candle that ended at W0 is read. */
async function held(r: Rig): Promise<void> {
  await autoHolding(r);
  r.clock.now = W0 + LAG;
  // (the watch looks at the order again within a few ms, and reads the band then)
}

const lines = (r: Rig, type: string): unknown[] => r.journal.ofType(type).map((line) => line["what"]);
const runLines = (r: Rig): unknown[] => lines(r, "auto_run");
const reads = (r: Rig): number => r.journal.ofType("auto_band").length;
const asked = (r: Rig): number => r.world.instances.reduce((n, ib) => n + ib.callsOf("reqHistoricalData").length, 0);
const order = (r: Rig) => {
  const record = r.bridge.orders()[0];
  assert.ok(record !== undefined);
  return record;
};

/** The trade held, the band read, and the take-profit moved out of the price's way (bid 2.90, +10% reached). */
async function open(r: BandRig): Promise<void> {
  history(r, QUIET, W0);
  await held(r);
  quote(r, "bid", 2.9);
  quote(r, "last", 2.91);
  await until(() => order(r).run?.state === "open", "the take-profit out of the way");
  assert.deepEqual(changes(r.world.current), [[1001, 150, 5.26, undefined]]);
}

/** As `open`, then the first target trades with the bid beside it: the trade is kept, its stop at 2.89. */
async function kept(r: BandRig): Promise<void> {
  await open(r);
  quote(r, "bid", 3.15);
  quote(r, "last", 3.17);
  await until(() => changes(r.world.current).length === 2, "the stop up");
  assert.deepEqual(changes(r.world.current)[1], [1002, 150, 2.8, 2.89]);
}

// ------------------------------------------------------------------ the band

test("band: 20 candles, 2 deviations, an EMA basis: the numbers of research/ema-vwap/band_break_study.py", () => {
  // The study's `band` on these closes: [index, basis, upper].
  const closes = [...Array.from({ length: 24 }, (_, i) => (i % 2 === 0 ? 2.5 : 2.54)), 2.61, 2.58, 2.7, 2.66, 2.81, 2.77, 2.95, 3.05, 2.98, 3.2];
  const expected: Array<[number, number, number]> = [
    [19, 2.518163, 2.558163],
    [23, 2.519099, 2.559099],
    [32, 2.702949, 3.047035],
    [33, 2.750287, 3.167539],
  ];
  const end = W0;
  const all = bars(closes, end);
  for (const [index, basis, upper] of expected) {
    // "now" is the end of that candle: the ones after it have not finished, and are left out.
    const at = (all[index]?.t ?? 0) * 1000 + BAR;
    const band = bandAt(all, at);
    assert.ok(band !== null, `candle ${index}`);
    assert.deepEqual([band.t, band.close], [all[index]?.t, closes[index]]);
    assert.ok(Math.abs(band.basis - basis) < 1e-6 && Math.abs(band.upper - upper) < 1e-6, `candle ${index}: ${band.basis} ${band.upper}`);
  }
  // The candle still forming is not read, to its last millisecond.
  assert.equal(bandAt(all, end - 1)?.close, 2.98);
  assert.equal(bandAt(all, end)?.close, 3.2);
  // Fewer than 20 finished candles: no band.
  assert.equal(BAND_LENGTH, 20);
  assert.equal(bandAt(all.slice(0, 19), end), null);
  assert.equal(bandAt(all.slice(0, 20), (all[19]?.t ?? 0) * 1000 + BAR - 1), null);
  assert.equal(bandAt([], end), null);
});

// ------------------------------------------------- out of the way, and back

test("run: off (the default) nothing is read and nothing moved; on, a clicked order is not the rule's", async (t) => {
  const off = await banded(t, { config: (c) => (c.auto.runOverBand = false) });
  history(off, QUIET, W0);
  await held(off);
  quote(off, "bid", 2.9);
  quote(off, "last", 2.91);
  await settle();
  assert.equal(asked(off), 0);
  assert.deepEqual(changes(off.world.current), []);
  assert.equal(order(off).run, null);

  const on = await banded(t);
  history(on, QUIET, W0);
  const clicked = await on.bridge.order(buy({ entry: "stop" }));
  taken(on, clicked.order_id);
  on.clock.now += 1000;
  on.world.positions.set(111, clicked.qty);
  on.world.current.emit("execDetails", -1, { symbol: "ABCD" }, { orderId: 1000, execId: "c1", shares: clicked.qty, price: 2.6, cumQty: clicked.qty, avgPrice: 2.6, time: "20261125 04:30:01" });
  on.world.current.emit("orderStatus", 1000, "Filled", clicked.qty, 0, 2.6);
  await settle();
  assert.deepEqual(on.watch.watching(), []);
  assert.equal(asked(on), 0);
});

test("run: with the take-profit's price over the band's upper line, and the trade at +10%, the order waits at the far price; with the band over it, it stays", async (t) => {
  const r = await banded(t);
  history(r, QUIET, W0);
  await held(r);
  await until(() => reads(r) === 1, "the band read");
  // One read, of 3-minute candles of every session, two days of them.
  const call = r.world.current.callsOf("reqHistoricalData")[0];
  assert.deepEqual(call?.args.slice(3, 7), ["2 D", "3 mins", "TRADES", 0]);
  const band = r.journal.ofType("auto_band")[0];
  assert.deepEqual([band?.["candles"], band?.["candle"], band?.["close"], band?.["target"], band?.["over"], band?.["kept"]], [30, new Date(W0 - BAR).toISOString(), 2.54, 3.16, true, false]);
  assert.ok(Math.abs(Number(band?.["upper"]) - 2.5592) < 0.001);
  // Without a live bid the watch could not see the price get there: nothing is moved yet.
  await settle();
  assert.deepEqual(changes(r.world.current), []);
  // Nor while the trade is not at +10% yet: a trade that never gets that far never has its take-profit touched.
  quote(r, "bid", 2.88);
  quote(r, "last", 2.88);
  await settle();
  assert.deepEqual(changes(r.world.current), []);
  assert.equal(order(r).run, null);

  quote(r, "bid", 2.89);
  await until(() => order(r).run !== null, "the take-profit out of the way");
  // The same order again, for all its shares, at +100% of the buy's trigger; the stop is not touched.
  assert.deepEqual(changes(r.world.current), [[1001, 150, 5.26, undefined]]);
  assert.deepEqual(r.world.current.modified()[0]?.order, { action: "SELL", orderType: "LMT", totalQuantity: 150, lmtPrice: 5.26, tif: "GTC", outsideRth: true, parentId: 1000, transmit: true });
  assert.deepEqual(order(r).run, { state: "open", target: 3.16, stop: 2.89 });
  assert.deepEqual([order(r).sent.take_profit, order(r).sent.first_take_profit, order(r).sent.stop], [5.26, 3.16, 2.36]);
  assert.deepEqual(runLines(r), ["open"]);
  const moved = r.journal.ofType("target_moved")[0];
  assert.deepEqual([moved?.["leg_order_id"], moved?.["qty"], moved?.["from"], moved?.["prices"]], [1001, 150, { take_profit: 3.16 }, { take_profit: 5.26 }]);
  assert.ok(r.said.some((line) => /take-profit 3\.16 stands over the band's upper line 2\.56: left open \(the order waits at 5\.26\)/.test(line)));

  // The same band at the same candle is not read twice, and the order is not sent twice.
  await settle();
  assert.equal(asked(r), 1);
  assert.equal(changes(r.world.current).length, 1);

  // The next candle leaves the band over the take-profit's price: back where it was placed.
  history(r, WILD, W0 + BAR);
  r.clock.now = W0 + BAR + LAG;
  await until(() => changes(r.world.current).length === 2, "the take-profit back");
  assert.deepEqual(changes(r.world.current)[1], [1001, 150, 3.16, undefined]);
  assert.equal(order(r).run, null);
  assert.equal(order(r).sent.take_profit, 3.16);
  assert.deepEqual(runLines(r), ["open", "back"]);
  assert.equal(asked(r), 2);
  // And while the band stays over it, it stays: the plain exit.
  history(r, WILD, W0 + 2 * BAR);
  r.clock.now = W0 + 2 * BAR + LAG;
  await until(() => reads(r) === 3, "the third read");
  await settle();
  assert.equal(changes(r.world.current).length, 2);
});

test("run: the band is read 3 s after each candle's end, not before, and once", async (t) => {
  const r = await banded(t);
  history(r, WILD, W0);
  // The trade begins a second after a candle's end: TWS is given its 3 s before the first read too.
  await autoHolding(r);
  quote(r, "bid", 2.9);
  r.clock.now = W0 + LAG - 1;
  await settle();
  assert.equal(asked(r), 0);
  r.clock.now = W0 + LAG;
  await until(() => reads(r) === 1, "the first read");
  r.clock.now = W0 + BAR + LAG - 1;
  await settle();
  assert.equal(asked(r), 1);
  r.clock.now = W0 + BAR + LAG;
  await until(() => reads(r) === 2, "the next candle's read");
  await settle();
  assert.equal(asked(r), 2);
  assert.deepEqual(changes(r.world.current), []);
  assert.equal(order(r).run, null);
});

test("run: with no band to read (too few candles, or TWS gives none) the take-profit stays where it was placed", async (t) => {
  const few = await banded(t);
  history(few, QUIET.slice(0, 19), W0);
  await held(few);
  quote(few, "bid", 2.9);
  await until(() => reads(few) === 1, "the read");
  await settle();
  assert.deepEqual(changes(few.world.current), []);
  assert.deepEqual([few.journal.ofType("auto_band")[0]?.["upper"], few.journal.ofType("auto_band")[0]?.["over"]], [null, null]);

  const none = await banded(t);
  none.world.historyError.set("ABCD", { code: 162, message: "Historical Market Data Service error message:HMDS query returned no data" });
  await held(none);
  quote(none, "bid", 2.9);
  await until(() => none.journal.ofType("auto_band_failed").length === 1, "the refusal");
  await settle();
  assert.deepEqual(changes(none.world.current), []);
  assert.equal(none.journal.ofType("auto_band_failed")[0]?.["code"], "tws_error");
  // Asked again 10 s later, and the same answer is one line in the log.
  assert.equal(asked(none), 1);
  none.clock.now += 10_000;
  await until(() => asked(none) === 2, "the second try");
  await settle();
  assert.equal(none.journal.ofType("auto_band_failed").length, 1);
});

test("run: a take-profit that is out of the way goes back when the band cannot be read any more", async (t) => {
  const r = await banded(t);
  await open(r);
  r.world.history.delete("ABCD");
  r.world.historyError.set("ABCD", { code: 162, message: "HMDS query returned no data" });
  // One candle later the last reading still counts.
  r.clock.now = W0 + BAR + LAG;
  await until(() => r.journal.ofType("auto_band_failed").length === 1, "the read that failed");
  await settle();
  assert.equal(changes(r.world.current).length, 1);
  // Two candles and more with none: back to the plain take-profit.
  r.clock.now = W0 + 2 * BAR + LAG + 2000;
  await until(() => changes(r.world.current).length === 2, "the take-profit back");
  assert.deepEqual(changes(r.world.current)[1], [1001, 150, 3.16, undefined]);
  assert.deepEqual(runLines(r), ["open", "back"]);
});

test("run: a take-profit that is out of the way goes back when the gain is gone: the bid at the price the exits were measured from", async (t) => {
  const r = await banded(t);
  await open(r);
  r.clock.now += 1000;
  // Between that price and +10% it stays where it is: no order is changed back and forth on the way.
  quote(r, "bid", 2.7);
  await settle();
  assert.equal(changes(r.world.current).length, 1);
  quote(r, "bid", 2.63);
  await until(() => changes(r.world.current).length === 2, "the take-profit back");
  assert.deepEqual(changes(r.world.current)[1], [1001, 150, 3.16, undefined]);
  assert.equal(order(r).run, null);
  // Up at +10% again, with the band still under the take-profit's price: out of the way again.
  r.clock.now += 1000;
  quote(r, "bid", 2.95);
  await until(() => changes(r.world.current).length === 3, "out of the way again");
  assert.deepEqual(changes(r.world.current)[2], [1001, 150, 5.26, undefined]);
  assert.deepEqual(runLines(r), ["open", "back", "open"]);
});

test("run: putBack (the bridge stopping): a take-profit that is out of the way for a trade not kept goes back; a kept trade with its stop raised stays as it is", async (t) => {
  const r = await banded(t);
  await open(r);
  r.clock.now += 1000;
  assert.equal(await r.watch.putBack(), 1);
  assert.deepEqual(changes(r.world.current)[1], [1001, 150, 3.16, undefined]);
  assert.equal(order(r).sent.take_profit, 3.16);
  assert.deepEqual(r.journal.ofType("auto_run").map((line) => [line["what"], line["why"]]), [["open", undefined], ["back", "stopping"]]);
  assert.ok(r.said.some((line) => /its take-profit is back at 3\.16 \(the bridge is stopping\)/.test(line)));
  // From here nothing is moved out of the way again, whatever the band says.
  r.clock.now += 1000;
  quote(r, "bid", 2.95);
  await settle();
  assert.equal(changes(r.world.current).length, 2);

  const k = await banded(t);
  await kept(k);
  k.clock.now += 1000;
  assert.equal(await k.watch.putBack(), 0);
  assert.equal(changes(k.world.current).length, 2);
  assert.deepEqual([order(k).sent.take_profit, order(k).sent.stop], [5.26, 2.89]);

  // With nothing out of the way there is nothing to do, and with the rule off nothing at all.
  const plain = await banded(t, { config: (c) => (c.auto.runOverBand = false) });
  await held(plain);
  assert.equal(await plain.watch.putBack(), 0);
  assert.deepEqual(changes(plain.world.current), []);
});

test("run: with the price at the take-profit already (the bid, or the last trade), it is not moved out of the way", async (t) => {
  // The last trade printed at the take-profit and the bid stands under it: the take-profit may be filling.
  const printed = await banded(t);
  history(printed, QUIET, W0);
  await held(printed);
  quote(printed, "last", 3.16);
  quote(printed, "bid", 3.0);
  await until(() => reads(printed) === 1, "the read");
  await settle();
  assert.equal(printed.world.current.modified().filter((sent) => sent.order.lmtPrice === 5.26).length, 0);

  const r = await banded(t);
  history(r, QUIET, W0);
  await held(r);
  quote(r, "bid", 3.16);
  await until(() => reads(r) === 1, "the read");
  await settle();
  assert.deepEqual(changes(r.world.current), []);
  // It fills there, as it always did.
  soldAtTarget(r, 1000);
  assert.deepEqual(r.watch.watching(), []);
});

// --------------------------------------------------------------- the trade kept

test("run: the first target trades with the take-profit out of the way: the trade is kept, its stop to +10%; a candle that closes under its band sells it", async (t) => {
  const r = await banded(t, { world: confirmsCancels });
  await kept(r);
  assert.deepEqual(order(r).run, { state: "kept", target: 3.16, stop: 2.89 });
  assert.deepEqual(runLines(r), ["open", "kept"]);
  const line = r.journal.ofType("auto_run")[1];
  assert.deepEqual([line?.["last"], line?.["bid"], line?.["target"], line?.["stop"]], [3.17, 3.15, 3.16, 2.89]);
  const stop = r.journal.ofType("auto_stop")[0];
  assert.deepEqual([stop?.["why"], stop?.["stop"], stop?.["stop_limit"], stop?.["qty"], stop?.["via"]], ["run", 2.89, 2.8, 150, "moved"]);
  assert.deepEqual([order(r).sent.stop, order(r).sent.take_profit], [2.89, 5.26]);
  // Nothing is sold by that: two orders changed, none added.
  assert.equal(r.world.allPlaced().length, 3);
  assert.equal(order(r).watch, null);

  // The candle it was kept in closes over its band (3.40 against an upper line near 2.98): held.
  history(r, [...QUIET, 3.4], W0 + BAR);
  r.clock.now = W0 + BAR + LAG;
  await until(() => reads(r) === 2, "that candle's band");
  await settle();
  assert.equal(changes(r.world.current).length, 2);
  assert.equal(order(r).watch, null);
  assert.deepEqual([r.journal.ofType("auto_band")[1]?.["close"], r.journal.ofType("auto_band")[1]?.["kept"]], [3.4, true]);

  // The next one closes at 3.00, under its upper line (near 3.07): everything is sold at the bid.
  history(r, [...QUIET, 3.4, 3.0], W0 + 2 * BAR);
  quote(r, "bid", 2.98);
  r.clock.now = W0 + 2 * BAR + LAG;
  await until(() => changes(r.world.current).length === 3, "the sell");
  // Through the take-profit order, moved from the far price to the bid less 2%; the stop still stands.
  assert.deepEqual(changes(r.world.current)[2], [1001, 150, 2.92, undefined]);
  assert.equal(order(r).watch?.state, "band_exit");
  const exit = r.journal.ofType("auto_watch").find((one) => one["what"] === "band_exit");
  assert.deepEqual([exit?.["candle"], exit?.["close"], exit?.["held"]], [new Date(W0 + BAR).toISOString(), 3, 150]);
  assert.ok(Number(exit?.["upper"]) > 3.0 && Number(exit?.["upper"]) < 3.1);
  const sell = r.journal.ofType("auto_sell")[0];
  assert.deepEqual([sell?.["why"], sell?.["qty"], sell?.["limit"], sell?.["via"]], ["band_exit", 150, 2.92, "take_profit"]);
  assert.ok(r.said.some((one) => /the 3-minute candle closed at 3\.00, under the band's upper line 3\.0\d: the kept trade is sold/.test(one)));

  assert.deepEqual(r.world.current.callsOf("cancelOrder"), []);

  // The bid falls away before it fills: the sell follows it down, as the stop's sell does. At 2.90 its
  // limit (2.84) comes under the stop at 2.89, so the stop is taken out first: one sell order at a time.
  quote(r, "bid", 2.9);
  r.clock.now += 1000; // past the re-sell interval, and the 300 ms kept between two changes to one order
  await until(() => changes(r.world.current).length === 4, "the sell moved down");
  assert.deepEqual(changes(r.world.current)[3], [1001, 150, 2.84, undefined]);
  assert.deepEqual(r.world.current.callsOf("cancelOrder").map((call) => call.args[0]), [1002]);

  const ib = r.world.current;
  r.world.positions.set(111, 0);
  ib.emit("execDetails", -1, { symbol: "ABCD" }, { orderId: 1001, execId: "x1", shares: 150, price: 2.9, cumQty: 150, avgPrice: 2.9, time: "20261125 04:36:10" });
  ib.emit("orderStatus", 1001, "Filled", 150, 0, 2.9);
  assert.deepEqual(r.watch.watching(), []);
  assert.equal(order(r).run, null);
  assert.deepEqual(lines(r, "auto_watch"), ["watching", "band_exit", "flat"]);
  assert.equal(r.world.allPlaced().length, 3);
});

test("run: a candle that had finished before the trade was kept does not sell it", async (t) => {
  const r = await banded(t);
  // The band is read at W0 + 3 s: its last finished candle closed at 2.54, under its upper line.
  await kept(r);
  await settle();
  assert.equal(changes(r.world.current).length, 2);
  assert.equal(order(r).watch, null);
});

test("run: a print at the target the bid does not bear out keeps nothing; the next one with the bid beside it does", async (t) => {
  const r = await banded(t);
  await open(r);
  quote(r, "bid", 2.8);
  quote(r, "last", 3.2);
  await settle();
  assert.equal(changes(r.world.current).length, 1);
  assert.deepEqual(runLines(r), ["open", "print_ignored"]);
  assert.equal(order(r).run?.state, "open");
  // Written down once, however many such prints come.
  quote(r, "last", 3.21);
  await settle();
  assert.deepEqual(runLines(r), ["open", "print_ignored"]);

  quote(r, "bid", 3.0);
  quote(r, "last", 3.16);
  await until(() => changes(r.world.current).length === 2, "the stop up");
  assert.deepEqual(changes(r.world.current)[1], [1002, 150, 2.8, 2.89]);
  assert.deepEqual(runLines(r), ["open", "print_ignored", "kept"]);
});

test("run: a trade under the target keeps nothing, and the stop stays where it was", async (t) => {
  const r = await banded(t);
  await open(r);
  quote(r, "bid", 3.1);
  quote(r, "last", 3.15);
  await settle();
  assert.equal(changes(r.world.current).length, 1);
  assert.equal(order(r).sent.stop, 2.36);
});

test("run: kept with the bid at the stop's level: no order fits there, and a bid under it is the stop being due", async (t) => {
  const r = await banded(t);
  await open(r);
  r.clock.now += 1000; // the sell below changes the take-profit order again: not "too soon" after the move
  // +20% prints while the bid stands a cent over 2.89: a stop there would sit inside the 1% it keeps from the bid.
  quote(r, "bid", 2.9);
  quote(r, "last", 3.16);
  await settle();
  assert.deepEqual(runLines(r), ["open", "kept"]);
  assert.equal(changes(r.world.current).length, 1);
  // The bid comes under it: the rule's stop is hit, and everything is sold at the bid.
  quote(r, "bid", 2.88);
  r.clock.now += STOP_GRACE;
  await until(() => changes(r.world.current).length === 2, "the sell");
  assert.deepEqual(changes(r.world.current)[1], [1001, 150, 2.82, undefined]);
  assert.equal(order(r).watch?.state, "stop_due");
  assert.equal(r.journal.ofType("auto_sell")[0]?.["why"], "stop_due");
});

test("run: a kept trade whose raised stop fills in TWS is over: the watch ends, and nothing more is sent", async (t) => {
  const r = await banded(t);
  await kept(r);
  const ib = r.world.current;
  r.world.positions.set(111, 0);
  ib.emit("execDetails", -1, { symbol: "ABCD" }, { orderId: 1002, execId: "s1", shares: 150, price: 2.88, cumQty: 150, avgPrice: 2.88, time: "20261125 04:31:00" });
  ib.emit("orderStatus", 1002, "Filled", 150, 0, 2.88);
  ib.emit("orderStatus", 1001, "Cancelled", 0, 150, 0);
  await settle();
  assert.deepEqual(r.watch.watching(), []);
  assert.equal(changes(r.world.current).length, 2);
  assert.equal(order(r).run, null);
});

// ------------------------------------------------------- hands, refusals, restarts

test("run: a take-profit moved by hand in TWS is left where it was put, and the rule is over for that order", async (t) => {
  const r = await banded(t);
  await open(r);
  r.world.current.reports(1001, { lmtPrice: 4 });
  await until(() => runLines(r).includes("by_hand"), "the hand seen");
  assert.equal(order(r).run, null);
  assert.ok(r.said.some((line) => /its take-profit was moved by hand \(4\.00\): the watch leaves it there/.test(line)));
  // The band going over the first price does not bring it back, and +20% trading keeps nothing.
  history(r, WILD, W0 + BAR);
  r.clock.now = W0 + BAR + LAG;
  quote(r, "bid", 3.15);
  quote(r, "last", 3.17);
  await settle();
  assert.equal(changes(r.world.current).length, 1);
  assert.equal(order(r).sent.stop, 2.36);
});

test("run: TWS refusing the take-profit's move three times ends the rule for that order; the take-profit stands where it was placed", async (t) => {
  const r = await banded(t, { ackWaitMs: 50, world: answering((id, change) => change && id === 1001, 201, "Order rejected - reason: price too far") });
  history(r, QUIET, W0);
  await held(r);
  quote(r, "bid", 2.9);
  quote(r, "last", 2.91);
  await until(() => r.journal.ofType("auto_run_failed").length === 1, "the first refusal");
  assert.equal(r.journal.ofType("auto_run_failed")[0]?.["code"], "tws_refused");
  // The book is back at the price TWS still has, and the order carries a note, not an error.
  assert.equal(order(r).sent.take_profit, 3.16);
  assert.equal(order(r).error, null);
  assert.match(order(r).note ?? "", /TWS did not take the take-profit's new price/);
  assert.equal(order(r).run, null);
  for (const tries of [2, 3]) {
    r.clock.now += 5000;
    await until(() => r.world.current.modified().length === tries, `try ${tries}`);
    await settle();
  }
  assert.deepEqual(runLines(r), ["gave_up"]);
  r.clock.now += 60_000;
  await settle();
  assert.equal(r.world.current.modified().length, 3);
  assert.equal(order(r).sent.take_profit, 3.16);
});

test("run: a restart takes a kept trade up as it finds it: the far take-profit and the raised stop are read back, and the band sells it", async (t) => {
  const dir = tempDir(t, "run-restart");
  let current: Rig | undefined;
  const journalOf = (): FileJournal => new FileJournal(dir, () => current?.clock.now ?? W0, [TOKEN]);
  const a = await banded(t, { journal: journalOf() });
  current = a;
  await kept(a);
  a.watch.close();
  a.link.stop();

  // The bridge starts again a candle later; TWS still has the three orders, the account the 150.
  // The candle that ended before the start closed under its band: it is not held against the trade.
  const world = (w: FakeTws): void => {
    for (const id of [1000, 1001, 1002]) w.orderIds.add(id);
    w.positions.set(111, 150);
    w.history.set("ABCD", bars([...QUIET, 2.6], W0 + BAR));
  };
  const b = await banded(t, { journal: journalOf(), now: W0 + BAR + 10_000, world });
  current = b;
  assert.deepEqual(b.watch.watching(), [1000]);
  assert.deepEqual([order(b).sent.take_profit, order(b).sent.first_take_profit, order(b).sent.stop], [5.26, 3.16, 2.89]);
  assert.deepEqual(order(b).run, { state: "kept", target: 3.16, stop: 2.89 });
  quote(b, "bid", 3.3);
  // (this rig's watch writes to the day's file, as the bridge does: the read is counted by what TWS was asked)
  await until(() => asked(b) === 1, "the band after the start");
  await settle();
  assert.deepEqual(changes(b.world.current), []);

  // The first candle to finish after the start closes under its band: sold.
  b.world.history.set("ABCD", bars([...QUIET, 2.6, 2.56], W0 + 2 * BAR));
  b.clock.now = W0 + 2 * BAR + LAG;
  await until(() => b.world.current.modified().length === 1, "the sell");
  assert.deepEqual(changes(b.world.current), [[1001, 150, 3.23, undefined]]);
  assert.equal(order(b).watch?.state, "band_exit");
});

test("run: a restart while the take-profit is out of the way and the trade not kept: it is the band's again, and goes back when the band says so", async (t) => {
  const dir = tempDir(t, "run-restart-open");
  let current: Rig | undefined;
  const journalOf = (): FileJournal => new FileJournal(dir, () => current?.clock.now ?? W0, [TOKEN]);
  const a = await banded(t, { journal: journalOf() });
  current = a;
  await open(a);
  a.watch.close();
  a.link.stop();

  const world = (w: FakeTws): void => {
    for (const id of [1000, 1001, 1002]) w.orderIds.add(id);
    w.positions.set(111, 150);
    w.history.set("ABCD", bars(WILD, W0 + BAR));
  };
  const b = await banded(t, { journal: journalOf(), now: W0 + BAR + 10_000, world });
  current = b;
  assert.deepEqual([order(b).sent.take_profit, order(b).sent.stop], [5.26, 2.36]);
  assert.deepEqual(order(b).run, { state: "open", target: 3.16, stop: 2.89 });
  quote(b, "bid", 2.7);
  // The band stands over the first price now: back where it was placed.
  await until(() => b.world.current.modified().length === 1, "the take-profit back");
  assert.deepEqual(changes(b.world.current), [[1001, 150, 3.16, undefined]]);
});

// ------------------------------------------- what an independent review found (2026-12-06)

test("run: a band exit with the bid just over the kept trade's stop takes the stop out first: its own sell would sit under it", async (t) => {
  const r = await banded(t, { world: confirmsCancels });
  await kept(r);
  // The candle closes under its band with the bid at 2.93: a sell 2% under it is 2.87, under the stop at 2.89,
  // and its own fills could print there and trigger the stop beside it.
  history(r, [...QUIET, 3.4, 3.0], W0 + 2 * BAR);
  quote(r, "bid", 2.93);
  r.clock.now = W0 + 2 * BAR + LAG;
  await until(() => changes(r.world.current).length === 3, "the sell");
  assert.deepEqual(r.world.current.callsOf("cancelOrder").map((call) => call.args[0]), [1002]);
  assert.deepEqual(changes(r.world.current)[2], [1001, 150, 2.87, undefined]);
  const cancel = r.journal.ofType("cancel").at(-1);
  assert.deepEqual([cancel?.["leg"], cancel?.["for"]], ["stop", "sell"]);
  // The cancel went out, and was confirmed, before the take-profit was moved under the market.
  const calls = r.world.current.calls.map((call) => call.name);
  assert.ok(calls.lastIndexOf("cancelOrder") < calls.lastIndexOf("modifyOrder"));
  assert.equal(order(r).legs.stop?.status, "Cancelled");
  assert.equal(order(r).watch?.state, "band_exit");
  // With the bid well over the stop the stop is left standing (the test above): 3.30 less 2% is 3.23.
});

test("run: with no live bid for 10 s a take-profit that is out of the way goes back: the watch could not see its price trade", async (t) => {
  const r = await banded(t);
  await open(r);
  const stream = r.world.streams()[0];
  assert.ok(stream !== undefined);
  r.world.current.streamError(stream.reqId, 354, "Requested market data is not subscribed");
  await settle();
  assert.equal(changes(r.world.current).length, 1);
  r.clock.now += 9000;
  await settle();
  assert.equal(changes(r.world.current).length, 1);
  r.clock.now += 1500;
  await until(() => changes(r.world.current).length === 2, "the take-profit back");
  assert.deepEqual(changes(r.world.current)[1], [1001, 150, 3.16, undefined]);
  assert.deepEqual(r.journal.ofType("auto_run").map((line) => [line["what"], line["why"]]), [["open", undefined], ["back", "no live bid"]]);
  assert.equal(order(r).run, null);
  // And it is not moved out again while there is no bid.
  r.clock.now += 5000;
  await settle();
  assert.equal(changes(r.world.current).length, 2);
});

test("run: a candle that shows the take-profit's price traded, with the trade not kept, puts it back (a stream that went quiet)", async (t) => {
  const r = await banded(t);
  await open(r);
  // No quote says so, but the next whole candle's high is over 3.16 (its close back at 2.60: the band stays low).
  const next = bars([...QUIET, 2.9, 2.6], W0 + 2 * BAR);
  const lastBar = next[next.length - 1];
  assert.ok(lastBar !== undefined);
  lastBar.h = 3.2;
  r.world.history.set("ABCD", bars([...QUIET, 2.9], W0 + BAR));
  r.clock.now = W0 + BAR + LAG;
  await until(() => reads(r) === 2, "the candle the move was made in");
  await settle();
  assert.equal(changes(r.world.current).length, 1);
  r.world.history.set("ABCD", next);
  r.clock.now = W0 + 2 * BAR + LAG;
  await until(() => changes(r.world.current).length === 2, "the take-profit back");
  assert.deepEqual(changes(r.world.current)[1], [1001, 150, 3.16, undefined]);
  assert.equal(r.journal.ofType("auto_run").at(-1)?.["why"], "its price traded and the trade was not kept");
});

test("run: a take-profit that began to fill as it was moved out does not leave the rest at the far price: back where it was placed", async (t) => {
  const r = await banded(t);
  await open(r);
  r.clock.now += 1000;
  // 50 of the 150 filled at 3.16 just as the move went out; TWS took the move for the other 100.
  halfSold(r, 1000, 3.16, 50);
  await until(() => changes(r.world.current).length === 2, "the take-profit back");
  // The same order again with its own size (what filled included, as TWS counts an order).
  assert.deepEqual(changes(r.world.current)[1], [1001, 150, 3.16, undefined]);
  assert.equal(order(r).sent.take_profit, 3.16);
  assert.equal(r.journal.ofType("auto_run").at(-1)?.["why"], "the take-profit had begun to sell");
  assert.equal(order(r).run, null);
  // From there it is the plain take-profit: nothing more of the rule's, whatever the band says.
  history(r, QUIET, W0 + BAR);
  r.clock.now = W0 + BAR + LAG;
  quote(r, "bid", 2.95);
  await settle();
  assert.equal(changes(r.world.current).length, 2);
});

test("run: putBack — a kept trade whose stop could not be raised yet is put back too (its gain is not protected in TWS), and with TWS away it is named to be put back by hand", async (t) => {
  const r = await banded(t);
  await open(r);
  r.clock.now += 1000;
  quote(r, "bid", 2.9); // too near 2.89 for a stop order to stand there
  quote(r, "last", 3.16);
  await settle();
  assert.equal(order(r).run?.state, "kept");
  assert.deepEqual([order(r).sent.take_profit, order(r).sent.stop], [5.26, 2.36]);
  assert.equal(await r.watch.putBack(), 1);
  assert.deepEqual([order(r).sent.take_profit, order(r).sent.stop], [3.16, 2.36]);
  assert.deepEqual(runLines(r), ["open", "kept", "back", "not_kept"]);

  const away = await banded(t);
  await open(away);
  away.world.mode = "refuse";
  away.world.drop();
  await until(() => !away.link.isReady(), "TWS gone");
  assert.equal(await away.watch.putBack(), 0);
  assert.ok(away.said.some((line) => /its take-profit could NOT be put back before stopping \(TWS is not connected\): it waits at 5\.26 in TWS; put it at 3\.16 by hand/.test(line)));
  assert.equal(away.journal.ofType("auto_run_failed").at(-1)?.["code"], "tws_down");
});

test("run: a restart after a crash finds a trade kept with its first stop still (no order fitted at the level): the day's log says it was kept", async (t) => {
  const dir = tempDir(t, "run-restart-kept-log");
  let current: Rig | undefined;
  const journalOf = (): FileJournal => new FileJournal(dir, () => current?.clock.now ?? W0, [TOKEN]);
  const a = await banded(t, { journal: journalOf() });
  current = a;
  await open(a);
  a.clock.now += 1000;
  quote(a, "bid", 2.9);
  quote(a, "last", 3.16);
  await settle();
  assert.equal(order(a).run?.state, "kept");
  // The bridge dies here: no putBack.
  a.watch.close();
  a.link.stop();

  const world = (w: FakeTws): void => {
    for (const id of [1000, 1001, 1002]) w.orderIds.add(id);
    w.positions.set(111, 150);
    w.history.set("ABCD", bars(QUIET, W0 + BAR));
  };
  const b = await banded(t, { journal: journalOf(), now: W0 + BAR + 10_000, world });
  current = b;
  assert.deepEqual([order(b).sent.take_profit, order(b).sent.stop], [5.26, 2.36]);
  assert.deepEqual(order(b).run, { state: "kept", target: 3.16, stop: 2.89 });
  // With room under the bid now, its stop goes up to the level.
  quote(b, "bid", 3.1);
  await until(() => b.world.current.modified().length === 1, "the stop up");
  assert.deepEqual(changes(b.world.current), [[1002, 150, 2.8, 2.89]]);
});

test("run: a kept trade's band is read once more 20 s later when the answer did not hold the candle that had just ended", async (t) => {
  const r = await banded(t, { world: confirmsCancels });
  await kept(r);
  // Three seconds after the candle's end TWS's history still ends with the candle before it.
  r.clock.now = W0 + BAR + LAG;
  quote(r, "bid", 3.0);
  await until(() => reads(r) === 2, "the read after the candle's end");
  await settle();
  assert.equal(asked(r), 2);
  assert.equal(order(r).watch, null);
  r.clock.now = W0 + BAR + LAG + 19_000;
  await settle();
  assert.equal(asked(r), 2);
  // Twenty seconds on it has the candle, closed under its band: the trade is sold. One more read, no third.
  history(r, [...QUIET, 2.52], W0 + BAR);
  r.clock.now = W0 + BAR + LAG + 20_000;
  await until(() => order(r).watch?.state === "band_exit", "the band exit");
  assert.equal(asked(r), 3);
  assert.equal(r.journal.ofType("auto_band").at(-1)?.["again"], true);
});

test("run: a candle that ends while TWS is answering is not read as finished: its last trades may be missing", async (t) => {
  const r = await banded(t);
  // TWS is slow: the first read goes out half a second before the candle [W0, W0 + 3 min) ends…
  await autoHolding(r);
  r.clock.now = W0 + BAR - 500;
  quote(r, "bid", 2.9);
  await until(() => asked(r) === 1, "asked");
  const reqId = r.world.current.callsOf("reqHistoricalData")[0]?.args[0] as number;
  // …and the answer, with that candle as it stood, comes 800 ms later.
  r.clock.now = W0 + BAR + 300;
  for (const bar of bars([...QUIET, 2.7], W0 + BAR)) r.world.current.emit("historicalData", reqId, String(bar.t), bar.o, bar.h, bar.l, bar.c, bar.v, bar.n, bar.c, false);
  r.world.current.emit("historicalData", reqId, "finished-0-0", -1, -1, -1, -1, -1, -1, -1, false);
  await until(() => reads(r) === 1, "the answer");
  const line = r.journal.ofType("auto_band")[0];
  assert.deepEqual([line?.["candle"], line?.["close"]], [new Date(W0 - BAR).toISOString(), 2.54]);
});

// ------------------------------------------------- the band on other candles (auto.runBandMinutes, 2026-12-08)

// The operator, of the 2-minute band, after research/ema-vwap/pop_real_scan.py: "Let's replace the current one with
// this and use this new one". W0 is the end of a 2-minute candle too.
const TWO = 120_000;
const twoMinute = (c: { auto: { runBandMinutes: number } }): void => {
  c.auto.runBandMinutes = 2;
};
/** 2-minute candles, one for each close, the last of them ending at `endMs`. */
function bars2(closes: number[], endMs: number): Candle[] {
  return closes.map((c, i) => ({ t: (endMs - (closes.length - i) * TWO) / 1000, o: c, h: c, l: c, c, v: 1000, n: 10 }));
}
const sizes = (r: Rig): unknown[] => r.world.current.callsOf("reqHistoricalData").map((call) => call.args[4]);

test("run: on 2-minute candles TWS is asked for 2-minute ones, 3 s after each of their ends, and not at a 3-minute candle's", async (t) => {
  const r = await banded(t, { config: twoMinute });
  r.world.history.set("ABCD", bars2(WILD, W0));
  await autoHolding(r);
  quote(r, "bid", 2.9);
  r.clock.now = W0 + LAG;
  await until(() => reads(r) === 1, "the first read");
  assert.deepEqual(sizes(r), ["2 mins"]);
  assert.equal(r.journal.ofType("auto_band")[0]?.["minutes"], 2);
  r.clock.now = W0 + TWO + LAG - 1;
  await settle();
  assert.equal(asked(r), 1);
  r.clock.now = W0 + TWO + LAG;
  await until(() => reads(r) === 2, "the read after the 2-minute candle's end");
  // Three minutes after W0 a 3-minute candle ends: not one of the band's.
  r.clock.now = W0 + BAR + LAG;
  await settle();
  assert.equal(asked(r), 2);
  r.clock.now = W0 + 2 * TWO + LAG;
  await until(() => reads(r) === 3, "the read after the next one's end");
  assert.deepEqual(sizes(r), ["2 mins", "2 mins", "2 mins"]);
  assert.deepEqual(changes(r.world.current), []);
});

test("run: on 2-minute candles a kept trade is sold at the first 2-minute close under the band's upper line", async (t) => {
  const r = await banded(t, { config: twoMinute });
  r.world.history.set("ABCD", bars2(QUIET, W0));
  await held(r);
  quote(r, "bid", 2.9);
  quote(r, "last", 2.91);
  await until(() => order(r).run?.state === "open", "the take-profit out of the way");
  quote(r, "bid", 3.15);
  quote(r, "last", 3.17);
  await until(() => changes(r.world.current).length === 2, "the stop up");
  assert.ok(r.said.some((one) => /it is sold when a 2-minute candle closes under the band's upper line/.test(one)));

  // The 2-minute candle it was kept in closes over its band: held.
  r.world.history.set("ABCD", bars2([...QUIET, 3.4], W0 + TWO));
  r.clock.now = W0 + TWO + LAG;
  await until(() => reads(r) === 2, "that candle's band");
  await settle();
  assert.equal(changes(r.world.current).length, 2);
  assert.equal(order(r).watch, null);
  // The answer held the candle that had just ended: it is not asked for a second time 20 s later.
  r.clock.now = W0 + TWO + LAG + 25_000;
  await settle();
  assert.equal(asked(r), 2);

  // The next one closes at 3.00, under its upper line: sold four minutes after W0, at a 2-minute candle's end.
  r.world.history.set("ABCD", bars2([...QUIET, 3.4, 3.0], W0 + 2 * TWO));
  quote(r, "bid", 2.98);
  r.clock.now = W0 + 2 * TWO + LAG;
  await until(() => changes(r.world.current).length === 3, "the sell");
  assert.deepEqual(changes(r.world.current)[2], [1001, 150, 2.92, undefined]);
  assert.equal(order(r).watch?.state, "band_exit");
  const exit = r.journal.ofType("auto_watch").find((one) => one["what"] === "band_exit");
  assert.deepEqual([exit?.["candle"], exit?.["close"]], [new Date(W0 + TWO).toISOString(), 3]);
  assert.ok(r.said.some((one) => /the 2-minute candle closed at 3\.00, under the band's upper line 3\.0\d: the kept trade is sold/.test(one)));
});

test("run: on 2-minute candles a take-profit that is out of the way goes back after two of them with no band read", async (t) => {
  const r = await banded(t, { config: twoMinute });
  r.world.history.set("ABCD", bars2(QUIET, W0));
  await held(r);
  quote(r, "bid", 2.9);
  quote(r, "last", 2.91);
  await until(() => order(r).run?.state === "open", "the take-profit out of the way");
  r.world.history.delete("ABCD");
  r.world.historyError.set("ABCD", { code: 162, message: "HMDS query returned no data" });
  r.clock.now = W0 + TWO + LAG;
  await until(() => r.journal.ofType("auto_band_failed").length === 1, "the read that failed");
  await settle();
  assert.equal(changes(r.world.current).length, 1);
  // Four minutes and a little with no reading (it would be six on 3-minute candles): back.
  r.clock.now = W0 + 2 * TWO + LAG + 2000;
  await until(() => changes(r.world.current).length === 2, "the take-profit back");
  assert.deepEqual(changes(r.world.current)[1], [1001, 150, 3.16, undefined]);
});

test("autoBandCandles: 2, 3 and 5-minute candles by TWS's names for them, 3-minute ones when not said, and no other length", async (t) => {
  const r = await banded(t, { config: (c) => (c.auto.runOverBand = false) });
  history(r, QUIET, W0);
  await autoHolding(r);
  await r.bridge.autoBandCandles(1000);
  for (const minutes of [2, 3, 5]) await r.bridge.autoBandCandles(1000, minutes);
  assert.deepEqual(sizes(r), ["3 mins", "2 mins", "3 mins", "5 mins"]);
  await refuses(r.bridge.autoBandCandles(1000, 4), 400, "bad_request");
  await refuses(r.bridge.autoBandCandles(1000, 1), 400, "bad_request");
  assert.equal(asked(r), 4);
});

test("run: on 2-minute candles the read waits its 3 s after a 2-minute candle's end only: a 3-minute candle's end a second ago holds nothing back", async (t) => {
  const r = await banded(t, { config: twoMinute });
  r.world.history.set("ABCD", bars2(WILD, W0));
  await autoHolding(r);
  quote(r, "bid", 2.9);
  r.clock.now = W0 + LAG;
  await until(() => reads(r) === 1, "the first read");
  // The clock is next looked at a second after W0 + 3 min: the 2-minute candle that ended a minute before is due.
  r.clock.now = W0 + BAR + 1000;
  await until(() => reads(r) === 2, "the read that was due");
  assert.equal(r.journal.ofType("auto_band")[1]?.["candle"], new Date(W0 - TWO).toISOString());
});

test("run: on 2-minute candles a kept trade's band is read once more 20 s later when the answer did not hold the candle that had just ended", async (t) => {
  const r = await banded(t, { config: twoMinute, world: confirmsCancels });
  r.world.history.set("ABCD", bars2(QUIET, W0));
  await held(r);
  quote(r, "bid", 2.9);
  quote(r, "last", 2.91);
  await until(() => order(r).run?.state === "open", "the take-profit out of the way");
  quote(r, "bid", 3.15);
  quote(r, "last", 3.17);
  await until(() => changes(r.world.current).length === 2, "the stop up");
  // Three seconds after the 2-minute candle's end TWS's history still ends with the candle before it.
  r.clock.now = W0 + TWO + LAG;
  quote(r, "bid", 3.0);
  await until(() => reads(r) === 2, "the read after the candle's end");
  await settle();
  assert.equal(asked(r), 2);
  assert.equal(order(r).watch, null);
  r.clock.now = W0 + TWO + LAG + 19_000;
  await settle();
  assert.equal(asked(r), 2);
  // Twenty seconds on it has the candle, closed under its band: sold. One more read, no third.
  r.world.history.set("ABCD", bars2([...QUIET, 2.52], W0 + TWO));
  r.clock.now = W0 + TWO + LAG + 20_000;
  await until(() => order(r).watch?.state === "band_exit", "the band exit");
  assert.equal(asked(r), 3);
  assert.equal(r.journal.ofType("auto_band").at(-1)?.["again"], true);
});

// ------------------------------------------------- the bridge's own refusals

test("autoMoveTarget: one change to the take-profit order of an automation's position, and what it refuses", async (t) => {
  const r = await rig(t, {
    now: W0,
    config: (c) => {
      c.auto.takeProfitPortion = 1;
      c.auto.stopToEntryAtPct = 0;
    },
  });
  await refuses(r.bridge.autoMoveTarget(999, 5.26), 404, "unknown_order");
  const record = await r.bridge.autoOrder({ ticker: "ABCD", alertPrice: 2.5, alertAt: new Date(r.clock.now).toISOString(), alertId: "pop-t1", validSec: 300, amountUsd: 400, notAfterMs: W0 + 30 * 60_000 });
  taken(r, record.order_id);
  r.clock.now += 1000;
  // While the buy can still fill, and with nothing held, nothing is moved.
  await refuses(r.bridge.autoMoveTarget(1000, 5.26), 409, "nothing_to_sell");
  r.world.positions.set(111, 150);
  r.world.current.emit("execDetails", -1, { symbol: "ABCD" }, { orderId: 1000, execId: "p1", shares: 50, price: 2.64, cumQty: 50, avgPrice: 2.64, time: "20261125 04:30:01" });
  r.world.current.emit("orderStatus", 1000, "Submitted", 50, 100, 2.64);
  await refuses(r.bridge.autoMoveTarget(1000, 5.26), 409, "busy", /the buy of order 1000 can still fill/);
  r.world.current.emit("execDetails", -1, { symbol: "ABCD" }, { orderId: 1000, execId: "p2", shares: 100, price: 2.64, cumQty: 150, avgPrice: 2.64, time: "20261125 04:30:02" });
  r.world.current.emit("orderStatus", 1000, "Filled", 150, 0, 2.64);

  await refuses(r.bridge.autoMoveTarget(1000, 0), 400, "bad_request");
  await refuses(r.bridge.autoMoveTarget(1000, 3.16), 409, "no_change");
  const moved = await r.bridge.autoMoveTarget(1000, 5.257);
  assert.deepEqual(moved, { order_id: 1000, leg_order_id: 1001, take_profit: 5.26, qty: 150 });
  assert.deepEqual(changes(r.world.current), [[1001, 150, 5.26, undefined]]);
  assert.equal(r.bridge.orders()[0]?.sent.take_profit, 5.26);
  // Two changes to one order are kept apart, and TWS's word on the first is waited for.
  await refuses(r.bridge.autoMoveTarget(1000, 3.16), 409, "busy", /TWS has not answered the last change/);
  r.world.current.reports(1001);
  await refuses(r.bridge.autoMoveTarget(1000, 3.16), 409, "too_soon");
  r.clock.now += 1000;
  await r.bridge.autoMoveTarget(1000, 3.16);
  assert.deepEqual(changes(r.world.current)[1], [1001, 150, 3.16, undefined]);
  r.world.current.reports(1001);
  r.clock.now += 1000;

  // One that has sold part is moved like any other, with its own size (what filled included); one that is gone is left alone.
  r.world.positions.set(111, 100);
  r.world.current.emit("execDetails", -1, { symbol: "ABCD" }, { orderId: 1001, execId: "t1", shares: 50, price: 3.16, cumQty: 50, avgPrice: 3.16, time: "20261125 04:31:00" });
  r.world.current.emit("orderStatus", 1001, "Submitted", 50, 100, 3.16);
  await r.bridge.autoMoveTarget(1000, 5.26);
  assert.deepEqual(changes(r.world.current)[2], [1001, 150, 5.26, undefined]);
  r.world.current.reports(1001);
  r.clock.now += 1000;
  r.world.current.emit("orderStatus", 1001, "Cancelled", 50, 100, 3.16);
  await refuses(r.bridge.autoMoveTarget(1000, 3.16), 409, "target_gone");
  assert.equal(r.world.current.modified().length, 3);
});

test("autoMoveTarget: a clicked order's take-profit is never moved", async (t) => {
  const r = await rig(t, { now: W0 });
  const clicked = await r.bridge.order(buy());
  taken(r, clicked.order_id);
  r.clock.now += 1000;
  r.world.positions.set(111, clicked.qty);
  r.world.current.emit("execDetails", -1, { symbol: "ABCD" }, { orderId: 1000, execId: "c1", shares: clicked.qty, price: 2.53, cumQty: clicked.qty, avgPrice: 2.53, time: "20261125 04:30:01" });
  r.world.current.emit("orderStatus", 1000, "Filled", clicked.qty, 0, 2.53);
  await refuses(r.bridge.autoMoveTarget(1000, 5), 409, "not_auto");
  assert.deepEqual(r.world.current.modified(), []);
});
