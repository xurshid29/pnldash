import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { OrderRecord } from "../src/book.js";
import { deltaCandles, readDelta, sliceSigns } from "../src/delta.js";
import { DELTA_READS_PER_10_MIN, DeltaWatch } from "../src/delta-watch.js";
import type { DeltaWatchHost } from "../src/delta-watch.js";
import { BridgeError } from "../src/errors.js";
import type { Journal, JournalFields } from "../src/journal.js";
import type { Candle } from "../src/link.js";
import { iso, tempDir, W0 } from "./scenes.js";

// The delta watch (`auto.deltaWatch`, src/delta.ts and src/delta-watch.ts, 2026-12-07): the volume delta of each held
// position's 3-minute candles from TWS's 5-second candles, written down, with a line when a divergence the research
// sold on appears. The operator chose "Watch only": it reads and writes, and has no way to touch an order.
//
// W0 is 09:30:00 UTC on 2026-11-25: the start of a 3-minute candle.

const SEC = 1000;
const BAR = 180 * SEC;

/** The 5-second candles of one 3-minute candle that starts at `startMs`: each slice [open, close, shares, high?, low?]. */
function slices(startMs: number, list: Array<[number, number, number, number?, number?]>): Candle[] {
  return list.map(([o, c, v, h, l], k) => ({ t: (startMs + k * 5 * SEC) / 1000, o, h: h ?? Math.max(o, c), l: l ?? Math.min(o, c), c, v, n: 1 }));
}

/** Ten quiet candles before `startMs`, each with a delta of +100 or -100: what "big" is measured by. */
function quiet(startMs: number, price = 2): Candle[] {
  const out: Candle[] = [];
  for (let k = 10; k >= 1; k--) out.push(...slices(startMs - k * BAR, [[price, price + (k % 2 === 0 ? 0.001 : -0.001), 100]]));
  return out;
}

class FakeHost implements DeltaWatchHost {
  orders: OrderRecord[] = [];
  readonly asked: Array<{ ticker: string; to: string }> = [];
  readonly bars = new Map<string, Candle[]>();
  fail: Error | null = null;
  allOrders(): OrderRecord[] {
    return this.orders;
  }
  async autoFineCandles(ticker: string, endMs: number): Promise<Candle[]> {
    this.asked.push({ ticker, to: iso(endMs) });
    if (this.fail !== null) throw this.fail;
    // The hour up to the instant asked for, as TWS gives it.
    return (this.bars.get(ticker) ?? []).filter((b) => b.t * 1000 < endMs && b.t * 1000 >= endMs - 3600 * SEC);
  }
}

class DayJournal implements Journal {
  readonly lines: JournalFields[] = [];
  readonly days = new Map<string, JournalFields[]>();
  write(type: string, fields: JournalFields = {}): void {
    this.lines.push(JSON.parse(JSON.stringify({ type, ...fields })) as JournalFields);
  }
  writeOrThrow(type: string, fields: JournalFields = {}): void {
    this.write(type, fields);
  }
  readDay(date: string): JournalFields[] {
    return this.days.get(date) ?? [];
  }
  addSecret(): void {}
}

function held(orderId: number, ticker: string, fill: number, qty = 100): OrderRecord {
  return { order_id: orderId, ticker, held_qty: qty, avg_fill_price: fill } as unknown as OrderRecord;
}

function watcher(t: TestContext, now = W0) {
  const host = new FakeHost();
  const journal = new DayJournal();
  const clock = { now };
  const said: string[] = [];
  const dir = tempDir(t, "delta");
  const watch = new DeltaWatch({ bridge: host, journal, dir, clock: () => clock.now, say: (m) => said.push(m), everyMs: 0 });
  const of = (what: string) => journal.lines.filter((line) => line["type"] === "auto_delta" && line["what"] === what);
  return { watch, host, journal, clock, said, dir, of };
}

// ----------------------------------------------------------- the arithmetic

test("delta: a slice is bought when it closed up, sold when it closed down; a flat one goes by the close before, then as the one before went", () => {
  const bars = slices(W0, [[2, 2, 10], [2, 2.01, 10], [2.01, 2.01, 10], [2.01, 2.0, 10], [2.0, 2.0, 10], [2.02, 2.02, 10], [2.02, 2.02, 10]]);
  // flat with nothing before: 0; up; flat at the same close: as before (+); down; flat at the same close: (-); flat over the close before: +; flat again: +
  assert.deepEqual(sliceSigns(bars), [0, 1, 1, -1, -1, 1, 1]);
});

test("delta: 3-minute candles on the clock, each with its prices, shares and delta", () => {
  const bars = [...slices(W0, [[2, 2.05, 300], [2.05, 2.02, 100, 2.07, 2.01]]), ...slices(W0 + BAR, [[2.02, 2.0, 500]])];
  assert.deepEqual(deltaCandles(bars), [
    { t: W0 / 1000, o: 2, h: 2.07, l: 2, c: 2.02, v: 400, delta: 200, slices: 2 },
    { t: (W0 + BAR) / 1000, o: 2.02, h: 2.02, l: 2, c: 2, v: 500, delta: -500, slices: 1 },
  ]);
});

test("delta: the signs are divergences of the price from the delta", () => {
  const c = (o: number, h: number, close: number, delta: number) => ({ t: 0, o, h, l: Math.min(o, close), c: close, v: Math.abs(delta) + 100, delta, slices: 2 });
  // 0, 1: quiet. 2: the buy's candle, bought into. 3: a green candle with a small red delta under the high.
  // 4: a green candle with a big red delta at the high. 5: the high met again on a small green delta. 6: a red candle, red delta, far under the high.
  const candles = [c(2, 2, 2, 100), c(2, 2, 2, -100), c(2, 2.2, 2.2, 1000), c(2.1, 2.15, 2.12, -50), c(2.12, 2.2, 2.15, -900), c(2.15, 2.19, 2.18, 400), c(2.1, 2.1, 2.05, -300)];
  const signs = (i: number) => readDelta(candles, 2, i).signs;
  assert.deepEqual(signs(2), []); // the buy's own candle: nothing to diverge from yet
  assert.deepEqual(signs(3), ["green_red"]); // 2.15 is under 99% of 2.20
  assert.deepEqual(signs(4), ["green_red", "green_big_red", "high_red", "weaker_high"]);
  assert.equal(readDelta(candles, 2, 4).big, true); // 900 against an average of 312.5
  assert.deepEqual(signs(5), ["weaker_high"]); // 2.19 is within 1% of 2.20; +400 is under half of +1000
  assert.deepEqual(signs(6), []);
  // Before the buy's candle nothing speaks of "the high since the buy".
  assert.deepEqual(readDelta(candles, 5, 4).signs, ["green_red", "green_big_red"]);
  assert.equal(readDelta(candles, 0, 0).times, null);
});

// ----------------------------------------------------------- the watch

test("delta watch: nothing held, nothing asked; an order that holds shares is watched from its fill", async (t) => {
  const w = watcher(t, W0 + 30 * SEC);
  w.host.orders = [{ ...held(7, "ABCD", 2), held_qty: 0 }];
  await w.watch.sweep();
  assert.deepEqual(w.host.asked, []);
  assert.deepEqual(w.journal.lines, []);

  w.host.orders = [held(7, "ABCD", 2)];
  w.host.bars.set("ABCD", [...quiet(W0), ...slices(W0, [[2, 2.05, 1000]])]);
  await w.watch.sweep();
  assert.deepEqual(w.of("watching"), [{ type: "auto_delta", what: "watching", order_id: 7, ticker: "ABCD", since: iso(W0 + 30 * SEC) }]);
  assert.deepEqual(w.watch.watching(), [{ order_id: 7, ticker: "ABCD" }]);
  // The buy's candle is still forming: read once, no line yet, and not read again before a candle ends.
  assert.equal(w.host.asked.length, 1);
  assert.deepEqual(w.of("candle"), []);
  w.clock.now += 60 * SEC;
  await w.watch.sweep();
  assert.equal(w.host.asked.length, 1);
});

test("delta watch: one line a finished candle, from the buy's own candle on, read five seconds after each candle's end", async (t) => {
  const w = watcher(t, W0 + 30 * SEC);
  w.host.orders = [held(7, "ABCD", 2)];
  w.host.bars.set("ABCD", [...quiet(W0), ...slices(W0, [[2, 2.05, 1000]]), ...slices(W0 + BAR, [[2.05, 2.04, 400]])]);
  await w.watch.sweep();
  // 4 s after the candle's end: not yet.
  w.clock.now = W0 + BAR + 4 * SEC;
  await w.watch.sweep();
  assert.equal(w.host.asked.length, 1);
  w.clock.now = W0 + BAR + 5 * SEC;
  await w.watch.sweep();
  assert.equal(w.host.asked.length, 2);
  assert.deepEqual(w.of("candle"), [
    {
      type: "auto_delta", what: "candle", order_id: 7, ticker: "ABCD", candle: iso(W0),
      open: 2, high: 2.05, low: 2, close: 2.05, volume: 1000, delta: 1000, times: 10, green: true, big: false, signs: [],
      fill: 2, gain_pct: 2.5, best_pct: 2.5, in_profit: true, up10: false,
    },
  ]);
  // The same candle is not written twice, and the quiet candles before the buy never are.
  w.clock.now += 20 * SEC;
  await w.watch.sweep();
  w.clock.now = W0 + 2 * BAR + 6 * SEC;
  await w.watch.sweep();
  assert.deepEqual(w.of("candle").map((line) => [line["candle"], line["delta"], line["in_profit"]]), [[iso(W0), 1000, true], [iso(W0 + BAR), -400, true]]);
  // The trade's 5-second candles are kept beside the log.
  const file = JSON.parse(fs.readFileSync(path.join(w.dir, "2026-11-25", "ABCD-7.json"), "utf8")) as { candles: unknown[]; fill: number; since: string };
  assert.equal(file.candles.length, 12);
  assert.equal(file.fill, 2);
  assert.equal(file.since, iso(W0 + 30 * SEC));
});

test("delta watch: a divergence the research sold on is said once a rule, with the price; nothing is ever asked of an order", async (t) => {
  const w = watcher(t, W0 + 30 * SEC);
  w.host.orders = [held(7, "ABCD", 2)];
  const bars = [
    ...quiet(W0),
    ...slices(W0, [[2, 2.05, 1000]]), // the buy's candle
    ...slices(W0 + BAR, [[2.05, 2.25, 5000]]), // +12.5%: the trade is 10% up from here on
    ...slices(W0 + 2 * BAR, [[2.25, 2.2, 300], [2.2, 2.24, 1000]]), // the high met again on +700 against +5000
    ...slices(W0 + 3 * BAR, [[2.24, 2.26, 200], [2.26, 2.2, 2000]]), // a new high on a red delta
    ...slices(W0 + 4 * BAR, [[2.2, 2.25, 100], [2.25, 2.21, 900]]), // the high met on a red delta again: no second word (the candle that made the high was sold into, so no "weaker")
  ];
  w.host.bars.set("ABCD", bars);
  await w.watch.sweep();
  for (let k = 1; k <= 5; k++) {
    w.clock.now = W0 + k * BAR + 6 * SEC;
    await w.watch.sweep();
  }
  assert.deepEqual(w.of("candle").map((line) => line["signs"]), [[], [], ["weaker_high"], ["high_red", "weaker_high"], ["green_red", "high_red"]]);
  assert.deepEqual(w.of("candle").map((line) => line["up10"]), [false, true, true, true, true]);
  assert.deepEqual(w.of("would_sell"), [
    { type: "auto_delta", what: "would_sell", order_id: 7, ticker: "ABCD", rule: "weaker_high", candle: iso(W0 + 2 * BAR), price: 2.24, fill: 2, gain_pct: 12 },
    { type: "auto_delta", what: "would_sell", order_id: 7, ticker: "ABCD", rule: "high_red", candle: iso(W0 + 3 * BAR), price: 2.2, fill: 2, gain_pct: 10 },
  ]);
  assert.deepEqual(w.said, [
    "auto ABCD delta (watching only): would sell at 2.24 (+12% from the buy): the high met again on under half the delta that made it, the trade 10% up before",
    "auto ABCD delta (watching only): would sell at 2.2 (+10% from the buy): the high met again on a red delta, the trade 10% up before",
  ]);

  // Inside the candles: the buy's own candle stood at +1000 as the buy filled, and the first bright red moment after it
  // was the second slice of the fourth candle (-1800 against a usual 740), written down once.
  const bright = { at: iso(W0 + 3 * BAR + 5 * SEC), secs: 515, price: 2.2, gain_pct: 10, running: -1800, usual: 740 };
  assert.deepEqual(w.of("bright"), [{ type: "auto_delta", what: "bright", order_id: 7, ticker: "ABCD", fill: 2, at_fill: { running: 1000, usual: 100 }, ...bright }]);

  // The order is flat: one more read ten seconds on, the watch's last word, and it is forgotten.
  w.host.orders = [{ ...held(7, "ABCD", 2), held_qty: 0 }];
  w.clock.now += 10 * SEC;
  await w.watch.sweep();
  assert.deepEqual(w.of("ended"), []);
  const asked = w.host.asked.length;
  w.clock.now += 10 * SEC;
  await w.watch.sweep();
  assert.equal(w.host.asked.length, asked + 1);
  assert.deepEqual(w.of("ended"), [
    {
      type: "auto_delta", what: "ended", order_id: 7, ticker: "ABCD", candles: 5,
      would: [
        { rule: "weaker_high", at: iso(W0 + 2 * BAR), price: 2.24, gain_pct: 12 },
        { rule: "high_red", at: iso(W0 + 3 * BAR), price: 2.2, gain_pct: 10 },
      ],
      at_fill: { running: 1000, usual: 100 },
      bright,
    },
  ]);
  assert.deepEqual(w.watch.watching(), []);
});

test("delta watch: the high signs wait for a trade that was 10% up; a green candle with a big red delta counts in profit only", async (t) => {
  const w = watcher(t, W0 + 30 * SEC);
  w.host.orders = [held(7, "ABCD", 2), held(8, "WXYZ", 2.2)];
  const bars = [
    ...quiet(W0),
    ...slices(W0, [[2, 2.1, 1000]]),
    ...slices(W0 + BAR, [[2.1, 2.12, 100], [2.12, 2.11, 3000]]), // green, a big red delta, the high met again: +5.5% for ABCD
  ];
  w.host.bars.set("ABCD", bars);
  w.host.bars.set("WXYZ", bars); // the same candles, bought higher: under water
  await w.watch.sweep();
  w.clock.now = W0 + 2 * BAR + 6 * SEC;
  await w.watch.sweep();
  const second = w.of("candle").filter((line) => line["candle"] === iso(W0 + BAR));
  assert.deepEqual(second.map((line) => [line["ticker"], line["signs"], line["in_profit"], line["up10"]]), [
    ["ABCD", ["green_red", "green_big_red", "high_red", "weaker_high"], true, false],
    ["WXYZ", ["green_red", "green_big_red", "high_red", "weaker_high"], false, false],
  ]);
  assert.deepEqual(w.of("would_sell").map((line) => [line["ticker"], line["rule"], line["price"]]), [["ABCD", "green_big_red", 2.11]]);
});

test("delta watch: a read that fails is written down and asked again later; TWS being away is nobody's failure", async (t) => {
  const w = watcher(t, W0 + BAR + 10 * SEC);
  w.host.orders = [held(7, "ABCD", 2)];
  w.host.bars.set("ABCD", [...quiet(W0), ...slices(W0, [[2, 2.05, 1000]])]);
  w.journal.days.set("2026-11-25", [{ type: "fill", t: iso(W0 + 20 * SEC), order_id: 7, leg: "parent", shares: 100 }]);
  w.host.fail = new BridgeError(503, "tws_down", "TWS is not connected: no candles for ABCD");
  await w.watch.sweep();
  assert.deepEqual(w.journal.lines.filter((line) => line["type"] === "auto_delta_failed"), []);
  w.host.fail = new BridgeError(502, "tws_error", "TWS gave no 5-second candles for ABCD: pacing (code 162)");
  await w.watch.sweep();
  assert.deepEqual(w.journal.lines.filter((line) => line["type"] === "auto_delta_failed"), [
    { type: "auto_delta_failed", order_id: 7, ticker: "ABCD", error: "TWS gave no 5-second candles for ABCD: pacing (code 162)" },
  ]);
  // Not again within half a minute…
  w.host.fail = null;
  w.clock.now += 20 * SEC;
  await w.watch.sweep();
  assert.equal(w.host.asked.length, 2);
  // …then it is, and the buy's candle (its fill is the log's: the helper was started after it) gets its line.
  w.clock.now += 15 * SEC;
  await w.watch.sweep();
  assert.equal(w.host.asked.length, 3);
  assert.deepEqual(w.of("watching").map((line) => line["since"]), [iso(W0 + 20 * SEC)]);
  assert.deepEqual(w.of("candle").map((line) => [line["candle"], line["partial"]]), [[iso(W0), undefined]]);
});

test("delta watch: a buy older than the hour TWS gives is marked as read in part", async (t) => {
  const w = watcher(t, W0 + 90 * 60 * SEC + 6 * SEC);
  w.host.orders = [held(7, "ABCD", 2)];
  w.journal.days.set("2026-11-25", [{ type: "fill", t: iso(W0 + 20 * SEC), order_id: 7, leg: "parent", shares: 100 }]);
  // Only the last minutes are in TWS's hour.
  w.host.bars.set("ABCD", [...slices(W0 + 87 * 60 * SEC, [[2.3, 2.31, 100]])]);
  await w.watch.sweep();
  assert.deepEqual(w.of("candle").map((line) => [line["candle"], line["partial"]]), [[iso(W0 + 87 * 60 * SEC), true]]);
});

test("delta watch: no more than a third of IB's ten-minute allowance of history requests; with many positions each is read in turn", async (t) => {
  const w = watcher(t, W0 + 30 * SEC);
  // Eight positions: 8 reads at each candle would be 27 in ten minutes.
  w.host.orders = Array.from({ length: 8 }, (_, k) => held(10 + k, `T${k}`, 2));
  for (let k = 0; k < 8; k++) w.host.bars.set(`T${k}`, [...quiet(W0), ...slices(W0, [[2, 2.05, 1000]])]);
  for (let minute = 0; minute <= 9; minute++) {
    w.clock.now = W0 + 30 * SEC + minute * 60 * SEC;
    await w.watch.sweep();
  }
  // Candle ends fall at 3, 6 and 9 minutes: 8 first reads + 8 + 4, then the budget is spent.
  assert.equal(w.host.asked.length, DELTA_READS_PER_10_MIN);
  // When the window has moved past the first eight reads, the four that were left out longest go first, then the rest.
  const before = w.host.asked.length;
  w.clock.now = W0 + 30 * SEC + 10 * 60 * SEC + 1 * SEC;
  await w.watch.sweep();
  assert.deepEqual(w.host.asked.slice(before).map((a) => a.ticker), ["T4", "T5", "T6", "T7", "T0", "T1", "T2", "T3"]);
});

test("delta watch: a trade that begins and ends inside one candle still leaves its seconds, the delta at its fill and its first bright red moment", async (t) => {
  // The buy fills 7 seconds into a candle that was being bought; 8 seconds later the candle's delta is bright red, and
  // the stop has the shares sold before the candle is over (CHGA, 2026-12-07: 94 seconds from the buy to the stop).
  const w = watcher(t, W0 + 8 * SEC);
  w.journal.days.set("2026-11-25", [{ type: "fill", t: iso(W0 + 7 * SEC), order_id: 7, leg: "parent", shares: 100 }]);
  w.host.orders = [held(7, "ABCD", 2.1)];
  w.host.bars.set("ABCD", [...quiet(W0), ...slices(W0, [[2, 2.1, 2000], [2.1, 2.1, 0], [2.1, 2.12, 500], [2.12, 2, 4000], [2, 1.9, 3000]])]);
  await w.watch.sweep();
  assert.deepEqual(w.of("bright"), []);
  w.host.orders = [{ ...held(7, "ABCD", 2.1), held_qty: 0 }];
  w.clock.now = W0 + 26 * SEC;
  await w.watch.sweep();
  w.clock.now = W0 + 36 * SEC;
  await w.watch.sweep();
  const bright = { at: iso(W0 + 15 * SEC), secs: 8, price: 2, gain_pct: -4.76, running: -1500, usual: 100 };
  assert.deepEqual(w.of("bright"), [{ type: "auto_delta", what: "bright", order_id: 7, ticker: "ABCD", fill: 2.1, at_fill: { running: 2000, usual: 100 }, ...bright }]);
  assert.deepEqual(w.of("candle"), []);
  assert.deepEqual(w.of("ended"), [{ type: "auto_delta", what: "ended", order_id: 7, ticker: "ABCD", candles: 0, would: [], at_fill: { running: 2000, usual: 100 }, bright }]);
  const file = JSON.parse(fs.readFileSync(path.join(w.dir, "2026-11-25", "ABCD-7.json"), "utf8")) as { candles: unknown[] };
  assert.equal(file.candles.length, 15); // the ten quiet candles' slices and the five of the trade's own candle
});
