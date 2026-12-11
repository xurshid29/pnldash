import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { defaultConfig } from "../src/config.js";
import type { AutoConfig } from "../src/config.js";
import { DeltaEntryWatch, ENTRY_LAG_MS, ENTRY_MAX_FOLLOW, ENTRY_POP_RESERVE, ENTRY_READS_PER_10_MIN, ENTRY_READ_SEC, sliceDelta } from "../src/delta-entry.js";
import type { DeltaEntryHost, EntryQuoteListener, RecordedPop } from "../src/delta-entry.js";
import { BridgeError } from "../src/errors.js";
import type { Journal, JournalFields } from "../src/journal.js";
import type { Candle } from "../src/link.js";
import { rig, TOKEN } from "./harness.js";
import { autoRig, iso, pop, tempDir, W0 } from "./scenes.js";

// The delta entry watch (`auto.deltaEntryWatch`, src/delta-entry.ts, 2026-12-11). The operator's rule for the 1-minute
// POP, as a channel that watches first ("Let's do it"): the POP candle's net, worked out from TWS's 1-second candles the
// way the chart's delta pane counts it; at 20% or more "would buy" as the plan does; under it the stock is followed for
// 15 minutes for the first green candle with 20% or more that closes over the POP candle's high: "would buy at its
// close". It writes lines and files. It buys nothing.
//
// W0 is 04:30:00 New York on 2026-11-25. The POP here: ABCD, its 1-minute candle ended at W0, closed 2.50, high 2.52.

const SEC = 1000;
const MIN = 60 * SEC;
const DAY = "2026-11-25";

/** One second of trades that starts `at`: its open and close, and its shares. */
function sec(at: number, open: number, close: number, shares: number): Candle {
  return { t: at / 1000, o: open, h: Math.max(open, close), l: Math.min(open, close), c: close, v: shares, n: 1 };
}

class FakeHost implements DeltaEntryHost {
  readonly asked: Array<{ ticker: string; end: string; seconds: number }> = [];
  readonly bars = new Map<string, Candle[]>();
  readonly fails = new Map<string, Error>();
  readonly quotes = new Map<string, { bid: number | null; ask: number | null }>();
  readonly quoteAsks: string[] = [];
  readonly streams = new Map<string, EntryQuoteListener>();
  readonly stopped: string[] = [];
  readonly streamFails = new Map<string, Error>();
  /** TWS's connection, by when it came up; null: none. */
  session: number | null = 1;
  linkSession(): number | null {
    return this.session;
  }
  async autoSecondCandles(ticker: string, endMs: number, seconds: number): Promise<Candle[]> {
    this.asked.push({ ticker, end: iso(endMs), seconds });
    const fail = this.fails.get(ticker);
    if (fail !== undefined) throw fail;
    return (this.bars.get(ticker) ?? []).filter((bar) => bar.t * 1000 >= endMs - seconds * 1000 && bar.t * 1000 < endMs);
  }
  async autoQuote(ticker: string): Promise<{ bid: number | null; ask: number | null }> {
    this.quoteAsks.push(ticker);
    return this.quotes.get(ticker) ?? { bid: null, ask: null };
  }
  async autoWatchQuotes(ticker: string, listener: EntryQuoteListener): Promise<() => void> {
    const fail = this.streamFails.get(ticker);
    if (fail !== undefined) throw fail;
    this.streams.set(ticker, listener);
    return () => {
      this.streams.delete(ticker);
      this.stopped.push(ticker);
    };
  }
  add(ticker: string, ...bars: Candle[]): void {
    this.bars.set(ticker, [...(this.bars.get(ticker) ?? []), ...bars]);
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

/** The operator's file, as far as this watch reads it: the plan's rules for a POP, and the watch on. */
function settings(change: (auto: AutoConfig) => void = () => undefined): AutoConfig {
  const { auto } = defaultConfig(TOKEN);
  auto.popCandleMinutes = 3;
  auto.deltaEntryWatch = true;
  auto.entryFrom = "high";
  auto.entryOverHighPct = 1;
  auto.maxTriggerGapPct = 5;
  auto.minPrice = 1;
  auto.minRanPct = 12;
  auto.minRvol1 = 12000;
  auto.maxSpreadPct = 5;
  change(auto);
  return auto;
}

function watch(t: TestContext, options: { auto?: AutoConfig; host?: FakeHost; journal?: DayJournal; now?: number; dir?: string } = {}) {
  const host = options.host ?? new FakeHost();
  const journal = options.journal ?? new DayJournal();
  const clock = { now: options.now ?? W0 + 4 * SEC };
  const dir = options.dir ?? tempDir(t, "delta-entry");
  const said: string[] = [];
  const paused: number[] = [];
  const pause = async (ms: number): Promise<void> => {
    paused.push(ms);
    clock.now += ms;
  };
  const made = new DeltaEntryWatch({ auto: options.auto ?? settings(), bridge: host, journal, dir, clock: () => clock.now, say: (m) => void said.push(m), everyMs: 0, spreadWaitMs: 5, pause });
  t.after(() => made.close());
  const send = async (p: RecordedPop): Promise<void> => {
    made.note(p);
    await made.idle();
  };
  return { watch: made, host, journal, clock, dir, said, paused, send, sweep: () => made.sweep() };
}

let count = 0;
/** A yellow POP of the 1-minute alert whose candle ended at `end`, heard four seconds later. */
function popAt(end: number, overrides: Partial<RecordedPop> = {}): RecordedPop {
  count += 1;
  return { alert_id: `one-${count}`, ticker: "ABCD", alert_at: iso(end + 4 * SEC), candle_tf: "1", price: 2.5, pop_high: 2.52, ran_pct: 14.5, rvol1: 500, on_list: null, list_rvol1: null, ...overrides };
}

/** The POP candle's seconds, bought: 2.40 before it, then +300, −100, +600 of 1,000 shares: a net of +80%. */
function boughtCandle(end: number): Candle[] {
  return [sec(end - 70 * SEC, 2.4, 2.4, 100), sec(end - 50 * SEC, 2.4, 2.42, 300), sec(end - 30 * SEC, 2.42, 2.41, 100), sec(end - 10 * SEC, 2.41, 2.5, 600)];
}

/** …and thin: +300, −600, +400 of 1,300 shares: a net of +7.7%. */
function thinCandle(end: number): Candle[] {
  return [sec(end - 70 * SEC, 2.4, 2.4, 100), sec(end - 50 * SEC, 2.4, 2.47, 300), sec(end - 30 * SEC, 2.47, 2.44, 600), sec(end - 10 * SEC, 2.44, 2.5, 400)];
}

const lines = (journal: DayJournal) => journal.lines.filter((line) => line["type"] === "auto_delta_entry");
const verdicts = (journal: DayJournal) => lines(journal).map((line) => [line["ticker"], line["action"], line["reason"]]);

// ------------------------------------------------------------ the candle's net

test("slice delta: each second that traded counts whole by its close against the traded second before it; the net is a share of the volume", () => {
  const end = W0;
  const read = sliceDelta(boughtCandle(end), end / 1000 - 60, end / 1000, false);
  assert.deepEqual([read.share, read.volume, read.slices, read.open, read.high, read.low, read.close], [80, 1000, 3, 2.4, 2.5, 2.4, 2.5]);
  assert.deepEqual([read.cross, read.share_without_big], [false, 20]); // 600 of 1,000 is over half: without it +300 −100 of the 1,000
  assert.equal(sliceDelta(thinCandle(end), end / 1000 - 60, end / 1000, false).share, 7.7);
});

test("slice delta: an equal close is read by the second's own open, then by the side before; empty seconds and seconds before the candle count for nothing", () => {
  const end = W0;
  const bars = [
    sec(end - 90 * SEC, 2.4, 2.45, 5000), // before the candle: it only gives the first second its "before"
    sec(end - 55 * SEC, 2.45, 2.45, 0), // no trade: not a slice
    sec(end - 50 * SEC, 2.44, 2.45, 100), // equal to the close before, up from its own open: bought
    sec(end - 40 * SEC, 2.45, 2.45, 200), // equal both ways: the side before, bought
    sec(end - 30 * SEC, 2.45, 2.43, 300), // down: sold
    sec(end - 20 * SEC, 2.43, 2.43, 400), // equal both ways: the side before, sold
  ];
  const read = sliceDelta(bars, end / 1000 - 60, end / 1000, false);
  assert.deepEqual([read.share, read.volume, read.slices], [-40, 1000, 4]);
  // the candle's first second with nothing before it at all: its own open decides
  assert.equal(sliceDelta([sec(end - 50 * SEC, 2.44, 2.45, 100)], end / 1000 - 60, end / 1000, false).share, 100);
  // no trade in the candle
  assert.deepEqual(sliceDelta(bars, end / 1000, end / 1000 + 60, false).share, null);
});

test("slice delta: the candle's first traded second is set against the last trade however long ago: TWS's empty seconds carry its price", () => {
  const end = W0;
  // The last trade was at 2.20 minutes before; TWS fills the seconds since with flat rows at 2.20 and no volume. The
  // candle opens with one print at 2.45 (its open and close the same) for 6,000 shares, then 1,000 sold and 3,000 bought.
  const quiet = [sec(end - 150 * SEC, 2.2, 2.2, 0), sec(end - 90 * SEC, 2.2, 2.2, 0)];
  const candle = [sec(end - 55 * SEC, 2.45, 2.45, 6000), sec(end - 30 * SEC, 2.45, 2.44, 1000), sec(end - 10 * SEC, 2.44, 2.5, 3000)];
  const read = sliceDelta([...quiet, ...candle], end / 1000 - 60, end / 1000, false);
  assert.deepEqual([read.share, read.no_before], [80, false]); // the print is bought: over the 2.20 before it
  // with nothing at all before it in the read, the print says nothing by itself (neither side), and the read says so
  const blind = sliceDelta(candle, end / 1000 - 60, end / 1000, false);
  assert.deepEqual([blind.share, blind.no_before], [20, true]);
  // an empty second inside the candle, before its first trade, serves as well
  assert.deepEqual(sliceDelta([sec(end - 58 * SEC, 2.2, 2.2, 0), ...candle], end / 1000 - 60, end / 1000, false).no_before, false);
});

test("slice delta: on a hot candle a second with over half of the volume counts for neither side, as the pane has it; on any other it counts", () => {
  const end = W0;
  // an opening print: 5,000 shares in one second up, then 1,000 sold and 500 bought
  const bars = [sec(end - 70 * SEC, 1.2, 1.2, 100), sec(end - 60 * SEC, 1.2, 1.36, 5000), sec(end - 40 * SEC, 1.36, 1.3, 1000), sec(end - 20 * SEC, 1.3, 1.34, 500)];
  const plain = sliceDelta(bars, end / 1000 - 60, end / 1000, false);
  assert.deepEqual([plain.share, plain.cross, plain.share_without_big], [69.2, false, -7.7]);
  const hot = sliceDelta(bars, end / 1000 - 60, end / 1000, true);
  assert.deepEqual([hot.share, hot.cross, hot.share_without_big], [-7.7, true, -7.7]);
  // no second with over half: hot or not, the same
  assert.deepEqual([sliceDelta(thinCandle(end), end / 1000 - 60, end / 1000, true).share, sliceDelta(thinCandle(end), end / 1000 - 60, end / 1000, true).share_without_big], [7.7, null]);
});

// ------------------------------------------------------------ a POP at the cut or more

test("delta entry: a POP candle bought by 20% or more is written down as 'would buy' the plan's way: over its high, by the plan's rules; nothing is followed", async (t) => {
  const w = watch(t);
  w.host.add("ABCD", ...boughtCandle(W0));
  const p = popAt(W0);
  await w.send(p);
  assert.deepEqual(w.host.asked, [{ ticker: "ABCD", end: iso(W0), seconds: ENTRY_READ_SEC }]);
  const [line] = lines(w.journal);
  assert.deepEqual([line?.["action"], line?.["reason"], line?.["share"], line?.["slices"], line?.["how"]], ["would_buy", "at_once", 80, 3, "at_once"]);
  // 1% over the POP candle's high 2.52
  assert.deepEqual([line?.["trigger"], line?.["trigger_gap_pct"], line?.["candle_end"], line?.["alert_id"]], [2.5452, 1.8, iso(W0), p.alert_id]);
  assert.equal(line?.["text"], "net +80%: would buy as now, if ≥ 2.55 (1% over its POP candle's high 2.52)");
  assert.deepEqual(w.watch.following(), []);
  assert.deepEqual([...w.host.streams.keys()], []);
  assert.deepEqual(w.host.quoteAsks, ["ABCD"]); // the plan's spread rule: one quote read
  // the seconds read are kept beside the log
  const kept = JSON.parse(fs.readFileSync(path.join(w.dir, DAY, "ABCD-043000.json"), "utf8")) as { reads: Array<{ what: string; candles: number[][] }>; source: string };
  assert.deepEqual([kept.reads.length, kept.reads[0]?.what, kept.reads[0]?.candles.length, kept.source], [1, "pop", 4, "TWS, 1 secs, trades, every session"]);
  assert.equal(w.said.length, 1);
});

test("delta entry: a POP heard at once is read only three seconds after its candle's end, when TWS has the candle's last seconds", async (t) => {
  const w = watch(t, { now: W0 + 1200 });
  w.host.add("ABCD", ...boughtCandle(W0));
  await w.send(popAt(W0, { alert_at: iso(W0 + 1200) }));
  assert.deepEqual(w.paused, [1800]);
  assert.deepEqual(verdicts(w.journal), [["ABCD", "would_buy", "at_once"]]);
  assert.equal(lines(w.journal)[0]?.["lag_ms"], 1200);
  // one heard four seconds after is read at once
  const late = watch(t);
  late.host.add("ABCD", ...boughtCandle(W0));
  await late.send(popAt(W0));
  assert.deepEqual(late.paused, []);
  // an alert stamped ahead of this clock (one of the two is off) waits those three seconds and no longer
  const ahead = watch(t, { now: W0 - 20_000 });
  ahead.host.add("ABCD", ...boughtCandle(W0));
  await ahead.send(popAt(W0, { alert_at: iso(W0 + 1200) }));
  assert.deepEqual(ahead.paused, [3000]);
});

test("delta entry: the plan's own rules stand: a trigger too far from the alert's price, or a wide spread, is no 'would buy'", async (t) => {
  const w = watch(t);
  w.host.add("ABCD", ...boughtCandle(W0));
  w.host.add("WXYZ", ...boughtCandle(W0));
  // a tall wick: the trigger over 2.70 stands 9% from the alert's 2.50
  await w.send(popAt(W0, { pop_high: 2.7 }));
  // bid and ask 10% apart
  w.host.quotes.set("WXYZ", { bid: 2.4, ask: 2.65 });
  await w.send(popAt(W0, { ticker: "WXYZ" }));
  assert.deepEqual(verdicts(w.journal), [["ABCD", "skipped", "wide_trigger_gap"], ["WXYZ", "skipped", "wide_spread"]]);
  assert.deepEqual(lines(w.journal).map((line) => line["share"]), [80, 80]);
  assert.equal(lines(w.journal)[1]?.["spread_pct"], 9.9);
});

test("delta entry: what is not judged, and why: another candle, the plan's floors, the hours, a late alert, an alert heard twice", async (t) => {
  const w = watch(t);
  w.host.add("ABCD", ...boughtCandle(W0));
  await w.send(popAt(W0, { candle_tf: "3" })); // the automation's own candle: not this watch's, no line
  await w.send(popAt(W0, { price: 0.8, pop_high: 0.81 }));
  await w.send(popAt(W0, { ran_pct: 11.9 }));
  await w.send(popAt(W0, { on_list: true, list_rvol1: 9000 }));
  await w.send(popAt(W0, { pop_high: null }));
  await w.send(popAt(W0 - 31 * MIN)); // its candle ended 03:59 New York
  w.clock.now = W0 + 31 * SEC;
  await w.send(popAt(W0, { alert_at: iso(W0 + 31 * SEC) }));
  assert.deepEqual(verdicts(w.journal).map((v) => v[2]), ["under_min_price", "small_pop", "low_rvol", "no_high", "outside_hours", "late"]);
  assert.deepEqual(w.host.asked, []); // none of them cost a read
  // off the list, or on it with enough RVol: judged
  w.clock.now = W0 + 4 * SEC;
  const judged = popAt(W0, { on_list: true, list_rvol1: 15000 });
  await w.send(judged);
  await w.send({ ...judged }); // the feed's replay
  assert.deepEqual(verdicts(w.journal).slice(6), [["ABCD", "would_buy", "at_once"]]);
  assert.equal(w.host.asked.length, 1);
});

test("delta entry: TWS without the seconds, or not connected: a line, and nothing else", async (t) => {
  const w = watch(t);
  await w.send(popAt(W0)); // TWS answers with no candle
  w.host.fails.set("WXYZ", new BridgeError(503, "tws_down", "TWS is not connected: no candles for WXYZ"));
  await w.send(popAt(W0, { ticker: "WXYZ" }));
  w.host.fails.set("QQQQ", new BridgeError(502, "tws_error", "TWS gave no 1-second candles for QQQQ: no data (code 162)"));
  await w.send(popAt(W0, { ticker: "QQQQ" }));
  assert.deepEqual(verdicts(w.journal), [["ABCD", "skipped", "no_seconds"], ["WXYZ", "error", "tws_down"], ["QQQQ", "error", "tws_error"]]);
  assert.deepEqual(w.watch.following(), []);
});

// ------------------------------------------------------------ a POP under the cut

/** A thin POP of ABCD at W0, followed: the rig, with the clock at the alert. */
async function followed(t: TestContext, change: (auto: AutoConfig) => void = () => undefined) {
  const w = watch(t, { auto: settings(change) });
  w.host.add("ABCD", ...thinCandle(W0));
  await w.send(popAt(W0));
  return w;
}

/** The stream's trades of the minute that starts `start`: each price heard a few seconds apart. */
function trades(w: Awaited<ReturnType<typeof followed>>, start: number, ...prices: number[]): void {
  prices.forEach((price, index) => {
    w.clock.now = start + (index + 1) * 5 * SEC;
    w.host.streams.get("ABCD")?.onPrice("last", price);
  });
}

test("delta entry: a POP candle under 20% is followed: a quote stream for 15 minutes, and a line that says what is waited for", async (t) => {
  const w = await followed(t);
  const [line] = lines(w.journal);
  assert.deepEqual([line?.["action"], line?.["reason"], line?.["share"], line?.["level"], line?.["until"]], ["following", "under_cut", 7.7, 2.52, iso(W0 + 15 * MIN)]);
  assert.equal(line?.["text"], "net +7.7%, under 20%: followed for 15 min for a green candle at 20% or more that closes over 2.52");
  assert.deepEqual(w.watch.following(), ["ABCD"]);
  assert.deepEqual([...w.host.streams.keys()], ["ABCD"]);
  assert.deepEqual(w.host.quoteAsks, []); // the stream gives the spread: no quote read
  // a later thin POP of the stock while it is followed is passed over…
  w.host.add("ABCD", ...thinCandle(W0 + MIN));
  w.clock.now = W0 + MIN + 4 * SEC;
  await w.send(popAt(W0 + MIN));
  assert.deepEqual([verdicts(w.journal)[1], lines(w.journal)[1]?.["share"]], [["ABCD", "skipped", "ticker_followed"], 7.7]);
  // …a later one bought by 20% or more is "would buy as now", and the following of the first goes on
  w.host.add("ABCD", ...boughtCandle(W0 + 2 * MIN));
  w.clock.now = W0 + 2 * MIN + 4 * SEC;
  await w.send(popAt(W0 + 2 * MIN));
  assert.deepEqual(verdicts(w.journal)[2], ["ABCD", "would_buy", "at_once"]);
  assert.deepEqual(w.watch.following(), ["ABCD"]);
});

test("delta entry: a candle of TWS that did not close at the alert's price is not the alert's candle (an alert heard a minute late): not judged", async (t) => {
  const w = watch(t);
  w.host.add("ABCD", ...boughtCandle(W0)); // closed 2.50
  await w.send(popAt(W0, { price: 2.56, pop_high: 2.58 }));
  const [line] = lines(w.journal);
  assert.deepEqual([line?.["action"], line?.["reason"], line?.["close"], line?.["share"]], ["skipped", "other_candle", 2.5, 80]);
  // within 1%: the same candle on another feed
  await w.send(popAt(W0, { ticker: "WXYZ", price: 2.51, pop_high: 2.53 }));
  w.host.add("QQQQ", ...boughtCandle(W0));
  await w.send(popAt(W0, { ticker: "QQQQ", price: 2.51, pop_high: 2.53 }));
  assert.deepEqual(verdicts(w.journal).slice(1), [["WXYZ", "skipped", "no_seconds"], ["QQQQ", "would_buy", "at_once"]]);
});

test("delta entry: only a minute whose last trade stands over the POP candle's high has its seconds read, two seconds after its end", async (t) => {
  const w = await followed(t);
  trades(w, W0, 2.49, 2.51, 2.5); // the first minute after the POP: under 2.52
  w.clock.now = W0 + MIN + ENTRY_LAG_MS;
  await w.sweep();
  assert.equal(w.host.asked.length, 1); // the POP's own read, no more
  trades(w, W0 + MIN, 2.5, 2.56, 2.55); // the second: over it
  w.clock.now = W0 + 2 * MIN + ENTRY_LAG_MS - 1;
  await w.sweep();
  assert.equal(w.host.asked.length, 1); // not before the lag
  w.clock.now = W0 + 2 * MIN + ENTRY_LAG_MS;
  await w.sweep();
  assert.deepEqual(w.host.asked[1], { ticker: "ABCD", end: iso(W0 + 2 * MIN), seconds: ENTRY_READ_SEC });
  // a minute with no trade heard is no candle
  w.clock.now = W0 + 3 * MIN + ENTRY_LAG_MS;
  await w.sweep();
  assert.equal(w.host.asked.length, 2);
});

test("delta entry: the first green candle with 20% or more that closes over the POP candle's high is 'would buy at its close'; one that is red, thin or under the high is not", async (t) => {
  const w = await followed(t);
  const listener = w.host.streams.get("ABCD");
  listener?.onPrice("bid", 2.55);
  listener?.onPrice("ask", 2.57);
  // minute 1: ends over the high, but red (it opened 2.60)
  w.host.add("ABCD", sec(W0 + 10 * SEC, 2.6, 2.6, 400), sec(W0 + 40 * SEC, 2.6, 2.55, 600));
  trades(w, W0, 2.6, 2.55);
  w.clock.now = W0 + MIN + ENTRY_LAG_MS;
  await w.sweep();
  // minute 2: green and over the high, its net only +9.1% (600 bought, 500 sold)
  w.host.add("ABCD", sec(W0 + MIN + 10 * SEC, 2.55, 2.54, 500), sec(W0 + MIN + 40 * SEC, 2.54, 2.58, 600));
  trades(w, W0 + MIN, 2.54, 2.58);
  w.clock.now = W0 + 2 * MIN + ENTRY_LAG_MS;
  await w.sweep();
  // minute 3: the stream's last trade stood over the high, the seconds close at it: not over it (its first second, 2.51 after
  // the 2.58 before it, counts as sold: a net of 0)
  w.host.add("ABCD", sec(W0 + 2 * MIN + 10 * SEC, 2.5, 2.51, 300), sec(W0 + 2 * MIN + 50 * SEC, 2.51, 2.52, 300));
  trades(w, W0 + 2 * MIN, 2.51, 2.53);
  w.clock.now = W0 + 3 * MIN + ENTRY_LAG_MS;
  await w.sweep();
  assert.deepEqual(verdicts(w.journal).slice(1), [["ABCD", "candle", "not_green"], ["ABCD", "candle", "under_cut"], ["ABCD", "candle", "under_level"]]);
  assert.deepEqual(lines(w.journal).slice(1).map((line) => [line["minutes_after"], line["share"], line["close"]]), [[1, -20, 2.55], [2, 9.1, 2.58], [3, 0, 2.52]]);
  assert.deepEqual(w.watch.following(), ["ABCD"]);

  // minute 4: green, 2.52 → 2.60, 900 of 1,000 shares bought: the candle
  w.host.add("ABCD", sec(W0 + 3 * MIN + 5 * SEC, 2.52, 2.56, 500), sec(W0 + 3 * MIN + 30 * SEC, 2.56, 2.55, 50), sec(W0 + 3 * MIN + 55 * SEC, 2.55, 2.6, 450));
  listener?.onPrice("bid", 2.59);
  listener?.onPrice("ask", 2.61);
  trades(w, W0 + 3 * MIN, 2.56, 2.6);
  w.clock.now = W0 + 4 * MIN + ENTRY_LAG_MS;
  await w.sweep();
  const line = lines(w.journal).at(-1);
  assert.deepEqual([line?.["action"], line?.["reason"], line?.["how"], line?.["share"], line?.["buy_price"], line?.["limit"]], ["would_buy", "at_close", "at_close", 90, 2.6, 2.626]);
  assert.deepEqual([line?.["price"], line?.["candles_unread"]], [2.5, 0]); // the POP's own price stays the line's price
  assert.deepEqual([line?.["minutes_after"], line?.["candles_read"], line?.["ask"], line?.["ask_within_limit"], line?.["spread_pct"]], [4, 4, 2.61, true, 0.77]);
  assert.equal(line?.["text"], "the 04:33 candle (New York): net +90%, closed 2.60 over 2.52: would buy at its close, up to 2.63 (the ask is 2.61)");
  // the following is over: the stream ended, and the stock has had its buy for the day
  assert.deepEqual([w.watch.following(), w.host.stopped, [...w.host.streams.keys()]], [[], ["ABCD"], []]);
  w.clock.now = W0 + 10 * MIN + 4 * SEC;
  await w.send(popAt(W0 + 10 * MIN));
  assert.deepEqual(verdicts(w.journal).at(-1), ["ABCD", "skipped", "ticker_done"]);
  // every read is in the stock's file
  const kept = JSON.parse(fs.readFileSync(path.join(w.dir, DAY, "ABCD-043000.json"), "utf8")) as { reads: Array<{ what: string }> };
  assert.deepEqual(kept.reads.map((read) => read.what), ["pop", "candle", "candle", "candle", "candle"]);
});

test("delta entry: no such candle in the 15 minutes: one line, the stream ended, and the stock may be judged again", async (t) => {
  const w = await followed(t);
  trades(w, W0 + 14 * MIN, 2.5, 2.49); // the last minute waited for: under the high
  w.clock.now = W0 + 15 * MIN + ENTRY_LAG_MS - 1;
  await w.sweep();
  assert.deepEqual(w.watch.following(), ["ABCD"]);
  w.clock.now = W0 + 15 * MIN + ENTRY_LAG_MS;
  await w.sweep();
  const line = lines(w.journal).at(-1);
  assert.deepEqual([line?.["action"], line?.["reason"], line?.["candles_read"]], ["no_breakout", "no_breakout", 0]);
  assert.equal(line?.["text"], "no green candle at 20% or more closed over 2.52 in 15 min (0 read)");
  assert.deepEqual([w.watch.following(), w.host.stopped], [[], ["ABCD"]]);
  // a minute over the high after the wait is nobody's
  await w.sweep();
  assert.equal(w.host.asked.length, 1);
  // the next POP of the stock is judged afresh
  w.host.add("ABCD", ...boughtCandle(W0 + 20 * MIN));
  w.clock.now = W0 + 20 * MIN + 4 * SEC;
  await w.send(popAt(W0 + 20 * MIN));
  assert.deepEqual(verdicts(w.journal).at(-1), ["ABCD", "would_buy", "at_once"]);
});

test("delta entry: a wide spread at the candle's close is no buy there; the following goes on", async (t) => {
  const w = await followed(t);
  const listener = w.host.streams.get("ABCD");
  listener?.onPrice("bid", 2.4);
  listener?.onPrice("ask", 2.65);
  w.host.add("ABCD", sec(W0 + 5 * SEC, 2.52, 2.56, 500), sec(W0 + 55 * SEC, 2.56, 2.6, 500));
  trades(w, W0, 2.56, 2.6);
  w.clock.now = W0 + MIN + ENTRY_LAG_MS;
  await w.sweep();
  assert.deepEqual(verdicts(w.journal).at(-1), ["ABCD", "candle", "wide_spread"]);
  assert.deepEqual(w.watch.following(), ["ABCD"]);
});

test("delta entry: a hot candle's big print is left out while following too: hot is read from the POP candle's volume and the alert's RVol", async (t) => {
  // The POP candle traded 1,300 shares at an RVol of 2,600%: a normal minute is 50 shares, and 500 make a candle hot.
  const w = watch(t);
  w.host.add("ABCD", ...thinCandle(W0));
  await w.send(popAt(W0, { rvol1: 2600 }));
  // a green candle over the high whose 700-share print is all of its buying: without it, 100 bought and 200 sold
  w.host.add("ABCD", sec(W0 + 5 * SEC, 2.52, 2.6, 700), sec(W0 + 30 * SEC, 2.6, 2.58, 200), sec(W0 + 50 * SEC, 2.58, 2.61, 100));
  trades(w, W0, 2.6, 2.61);
  w.clock.now = W0 + MIN + ENTRY_LAG_MS;
  await w.sweep();
  const line = lines(w.journal).at(-1);
  assert.deepEqual([line?.["action"], line?.["reason"], line?.["share"], line?.["cross"], line?.["share_without_big"]], ["candle", "under_cut", -10, true, -10]);
  // the same seconds after a POP whose alert says nothing of its RVol: the print counts, and it is the candle
  const plain = watch(t);
  plain.host.add("ABCD", ...thinCandle(W0), sec(W0 + 5 * SEC, 2.52, 2.6, 700), sec(W0 + 30 * SEC, 2.6, 2.58, 200), sec(W0 + 50 * SEC, 2.58, 2.61, 100));
  await plain.send(popAt(W0, { rvol1: null }));
  plain.clock.now = W0 + 20 * SEC;
  plain.host.streams.get("ABCD")?.onPrice("last", 2.61);
  plain.clock.now = W0 + MIN + ENTRY_LAG_MS;
  await plain.sweep();
  assert.deepEqual(verdicts(plain.journal).at(-1), ["ABCD", "would_buy", "at_close"]);
  assert.deepEqual([lines(plain.journal).at(-1)?.["share"], lines(plain.journal).at(-1)?.["cross"]], [60, false]);
});

test("delta entry: a minute over the high that is plainly red by the stream's own prices costs no read; one whose open cannot be told is read", async (t) => {
  const w = await followed(t);
  trades(w, W0, 2.6, 2.58); // the first minute: no price heard before it, so its open cannot be told from the stream: read
  w.host.add("ABCD", sec(W0 + 10 * SEC, 2.6, 2.6, 400), sec(W0 + 40 * SEC, 2.6, 2.58, 600));
  w.clock.now = W0 + MIN + ENTRY_LAG_MS;
  await w.sweep();
  assert.equal(w.host.asked.length, 2);
  // the second: 2.58 before it, 2.57 its first price, 2.55 its last: red whichever its open was, though it stands over 2.52
  trades(w, W0 + MIN, 2.57, 2.55);
  w.clock.now = W0 + 2 * MIN + ENTRY_LAG_MS;
  await w.sweep();
  assert.equal(w.host.asked.length, 2);
  // the third: 2.55 before it, first 2.53, last 2.54: green if it opened at 2.53: read
  trades(w, W0 + 2 * MIN, 2.53, 2.54);
  w.clock.now = W0 + 3 * MIN + ENTRY_LAG_MS;
  await w.sweep();
  assert.equal(w.host.asked.length, 3);
});

test("delta entry: the following ends at 16:00 New York, where the hours judged end", async (t) => {
  const end = W0 + (11 * 60 + 25) * MIN; // the POP candle ended 15:55 New York
  const w = watch(t, { now: end + 4 * SEC });
  w.host.add("ABCD", ...thinCandle(end));
  await w.send(popAt(end));
  const [line] = lines(w.journal);
  assert.deepEqual([line?.["action"], line?.["until"]], ["following", iso(end + 5 * MIN)]);
  assert.match(String(line?.["text"]), /followed for 5 min /);
  w.clock.now = end + 5 * MIN + ENTRY_LAG_MS;
  await w.sweep();
  assert.deepEqual(verdicts(w.journal).at(-1), ["ABCD", "no_breakout", "no_breakout"]);
  assert.match(String(lines(w.journal).at(-1)?.["text"]), /in 5 min \(0 read\)$/);
});

test("delta entry: a candle over the high that could not be read may have been the one: the following does not end as a clean 'no'", async (t) => {
  const w = await followed(t);
  w.host.fails.set("ABCD", new BridgeError(502, "tws_error", "TWS gave no 1-second candles for ABCD: pacing violation (code 162)"));
  trades(w, W0, 2.56, 2.6);
  w.clock.now = W0 + MIN + ENTRY_LAG_MS;
  await w.sweep();
  assert.deepEqual(verdicts(w.journal).at(-1), ["ABCD", "candle", "tws_error"]);
  w.clock.now = W0 + 15 * MIN + ENTRY_LAG_MS;
  await w.sweep();
  const line = lines(w.journal).at(-1);
  assert.deepEqual([line?.["action"], line?.["reason"], line?.["candles_read"], line?.["candles_unread"]], ["no_breakout", "unread", 0, 1]);
  assert.equal(line?.["text"], "no green candle at 20% or more closed over 2.52 in 15 min among the 0 read; 1 could not be read");
});

test("delta entry: TWS's connection drops: the streams are gone with it, and every following ends with a line, not as 'no breakout'", async (t) => {
  const w = await followed(t);
  w.host.add("WXYZ", ...thinCandle(W0));
  await w.send(popAt(W0, { ticker: "WXYZ" }));
  assert.deepEqual(w.watch.following(), ["ABCD", "WXYZ"]);
  await w.sweep();
  assert.deepEqual(w.watch.following(), ["ABCD", "WXYZ"]); // the same connection: nothing
  w.host.session = 2; // a new connection: the old one's streams ended with it, nobody was told
  await w.sweep();
  assert.deepEqual(verdicts(w.journal).slice(-2), [["ABCD", "error", "no_stream"], ["WXYZ", "error", "no_stream"]]);
  assert.deepEqual(w.watch.following(), []);
  // the places are free, and a new POP is followed on the new connection
  w.host.add("QQQQ", ...thinCandle(W0));
  await w.send(popAt(W0, { ticker: "QQQQ" }));
  w.host.session = null; // …and no connection at all ends it too
  await w.sweep();
  assert.deepEqual(verdicts(w.journal).at(-1), ["QQQQ", "error", "no_stream"]);
});

test("delta entry: the same seconds wanted twice within moments (a new POP of a followed stock, and that minute's own look) are one request", async (t) => {
  const w = await followed(t);
  // the first minute after the POP ends over the high, thin; a new POP alert names that very minute as its candle
  w.host.add("ABCD", sec(W0 + 10 * SEC, 2.5, 2.56, 300), sec(W0 + 30 * SEC, 2.56, 2.53, 600), sec(W0 + 50 * SEC, 2.53, 2.58, 400));
  trades(w, W0, 2.56, 2.58);
  w.clock.now = W0 + MIN + ENTRY_LAG_MS;
  await w.sweep();
  w.clock.now = W0 + MIN + 4 * SEC;
  await w.send(popAt(W0 + MIN, { price: 2.58, pop_high: 2.58 }));
  assert.deepEqual(w.host.asked.map((ask) => ask.end), [iso(W0), iso(W0 + MIN)]);
  assert.deepEqual(verdicts(w.journal).slice(1), [["ABCD", "candle", "under_cut"], ["ABCD", "skipped", "ticker_followed"]]);
});

// ------------------------------------------------------------ its limits

test(`delta entry: at most ${ENTRY_MAX_FOLLOW} stocks are followed at once; a stream TWS refuses or ends is a line and no following`, async (t) => {
  const w = watch(t);
  const tickers = ["AAAA", "BBBB", "CCCC", "DDDD", "EEEE", "FFFF"];
  for (const ticker of tickers) w.host.add(ticker, ...thinCandle(W0));
  for (const ticker of tickers) await w.send(popAt(W0, { ticker }));
  assert.deepEqual(w.watch.following(), tickers.slice(0, ENTRY_MAX_FOLLOW));
  assert.deepEqual(verdicts(w.journal).at(-1), ["FFFF", "skipped", "too_many"]);
  // TWS ends one stream (no market data for the stock): its following is over, with a line
  w.host.streams.get("AAAA")?.onError?.(354, "Requested market data is not subscribed");
  assert.deepEqual(verdicts(w.journal).at(-1), ["AAAA", "error", "no_stream"]);
  assert.deepEqual(w.watch.following(), tickers.slice(1, ENTRY_MAX_FOLLOW));
  // …and a place is free again; a stream that cannot be opened at all is a line too
  w.host.add("GGGG", ...thinCandle(W0));
  w.host.streamFails.set("GGGG", new BridgeError(404, "unknown_ticker", "TWS knows no US stock GGGG"));
  await w.send(popAt(W0, { ticker: "GGGG" }));
  assert.deepEqual(verdicts(w.journal).at(-1), ["GGGG", "error", "no_stream"]);
  assert.equal(w.watch.following().includes("GGGG"), false);
});

test(`delta entry: no more than ${ENTRY_READS_PER_10_MIN} reads of seconds in ten minutes, a clock set back frees none; closing ends every stream and judges nothing more`, async (t) => {
  const w = watch(t);
  for (let i = 0; i < ENTRY_READS_PER_10_MIN + 1; i += 1) {
    const ticker = `T${String(i).padStart(3, "0")}`;
    w.host.add(ticker, ...boughtCandle(W0));
    await w.send(popAt(W0, { ticker }));
  }
  assert.equal(w.host.asked.length, ENTRY_READS_PER_10_MIN);
  assert.deepEqual(verdicts(w.journal).at(-1), [`T${String(ENTRY_READS_PER_10_MIN).padStart(3, "0")}`, "error", "busy"]);
  // the computer's clock set a second back: the reads asked for are still counted
  w.clock.now = W0 + 3 * SEC;
  w.host.add("BACK", ...boughtCandle(W0));
  await w.send(popAt(W0, { ticker: "BACK", alert_at: iso(W0 + 3 * SEC) }));
  assert.deepEqual([w.host.asked.length, verdicts(w.journal).at(-1)], [ENTRY_READS_PER_10_MIN, ["BACK", "error", "busy"]]);
  // ten minutes on there is room again
  w.clock.now = W0 + 10 * MIN + 4 * SEC;
  w.host.add("ABCD", ...thinCandle(W0 + 10 * MIN));
  await w.send(popAt(W0 + 10 * MIN));
  assert.deepEqual(w.watch.following(), ["ABCD"]);
  w.watch.close();
  assert.deepEqual([w.watch.following(), w.host.stopped], [[], ["ABCD"]]);
  const before = w.journal.lines.length;
  await w.send(popAt(W0 + 10 * MIN, { ticker: "WXYZ" }));
  await w.watch.sweep();
  assert.equal(w.journal.lines.length, before);
});

test(`delta entry: ${ENTRY_POP_RESERVE} of the reads are kept for POPs: a followed stock's candle is not read on the last of them, a new POP is`, async (t) => {
  const w = await followed(t); // one read: ABCD's POP
  for (let i = 0; i < ENTRY_READS_PER_10_MIN - ENTRY_POP_RESERVE - 1; i += 1) {
    const ticker = `T${String(i).padStart(3, "0")}`;
    w.host.add(ticker, ...boughtCandle(W0));
    await w.send(popAt(W0, { ticker }));
  }
  assert.equal(w.host.asked.length, ENTRY_READS_PER_10_MIN - ENTRY_POP_RESERVE);
  // ABCD's first minute stands over the high: its candle is not read, and its line says so
  trades(w, W0, 2.56, 2.6);
  w.clock.now = W0 + MIN + ENTRY_LAG_MS;
  await w.sweep();
  assert.deepEqual(verdicts(w.journal).at(-1), ["ABCD", "candle", "busy"]);
  assert.equal(w.host.asked.length, ENTRY_READS_PER_10_MIN - ENTRY_POP_RESERVE);
  // a POP still is
  w.host.add("WXYZ", ...boughtCandle(W0 + MIN));
  w.clock.now = W0 + MIN + 4 * SEC;
  await w.send(popAt(W0 + MIN, { ticker: "WXYZ" }));
  assert.deepEqual(verdicts(w.journal).at(-1), ["WXYZ", "would_buy", "at_once"]);
});

test("delta entry: after a restart the day's judged alerts and the stocks bought at a close come back from the log", async (t) => {
  const journal = new DayJournal();
  const heard = popAt(W0);
  journal.days.set(DAY, [
    { type: "auto_delta_entry", alert_id: heard.alert_id, ticker: "ABCD", action: "following", reason: "under_cut" },
    { type: "auto_delta_entry", alert_id: "one-earlier", ticker: "WXYZ", action: "would_buy", reason: "at_close" },
    { type: "auto_delta_entry", alert_id: "one-other", ticker: "QQQQ", action: "would_buy", reason: "at_once" },
  ]);
  const w = watch(t, { journal });
  for (const ticker of ["ABCD", "WXYZ", "QQQQ"]) w.host.add(ticker, ...boughtCandle(W0));
  await w.send(heard); // the feed's replay: not judged again
  await w.send(popAt(W0, { ticker: "WXYZ" })); // its buy at a close is done for the day
  await w.send(popAt(W0, { ticker: "QQQQ" })); // a "would buy as now" does not use the stock up: it may never have filled
  assert.deepEqual(verdicts(w.journal), [["WXYZ", "skipped", "ticker_done"], ["QQQQ", "would_buy", "at_once"]]);
});

// ------------------------------------------------------------ with the automation and the bridge

test("delta entry: the automation hands over each yellow POP it writes down and does not trade, with the alert's readings", async (t) => {
  const got: RecordedPop[] = [];
  const a = await autoRig(t, { mode: "on", config: (config) => (config.auto.popCandleMinutes = 3), onRecordedPop: (_ticker, _at, p) => void got.push(p) });
  const base = pop(W0);
  const one = { ...base, setup: { ...base.setup, candle_tf: "1", ran_pct: 14.5, pop_high: 2.52, tv_rv1: 1465, on_screen: true, rv1: 15000 } };
  assert.equal(await a.send(one), undefined);
  assert.deepEqual(got, [{ alert_id: one.id, ticker: "ABCD", alert_at: iso(W0), candle_tf: "1", price: 2.5, pop_high: 2.52, ran_pct: 14.5, rvol1: 1465, on_list: true, list_rvol1: 15000 }]);
  assert.deepEqual(a.world.allPlaced(), []);
});

test("delta entry: the bridge asks TWS for 1-second candles of trades, every session, and opens and ends a plain quote stream", async (t) => {
  const r = await rig(t);
  const end = W0;
  r.world.history.set("ABCD", [
    { t: (end - 10 * SEC) / 1000, o: 2.5, h: 2.6, l: 2.4, c: 2.55, v: 800, n: 9 },
    { t: end / 1000, o: 2.55, h: 2.6, l: 2.5, c: 2.6, v: 100, n: 2 }, // the second that starts at the instant is not before it
  ]);
  const candles = await r.bridge.autoSecondCandles("abcd", end, 180);
  assert.deepEqual(candles.map((c) => c.t), [(end - 10 * SEC) / 1000]);
  const [call] = r.world.current.callsOf("reqHistoricalData");
  assert.deepEqual(call?.args.slice(3), ["180 S", "1 secs", "TRADES", 0, 2, false]);

  const heard: Array<[string, number]> = [];
  const stop = await r.bridge.autoWatchQuotes("abcd", { onPrice: (field, price) => void heard.push([field, price]) });
  assert.equal(r.world.streams().length, 1);
  stop();
  assert.deepEqual(r.world.streams(), []);
  assert.deepEqual(r.world.allPlaced(), []);
});
