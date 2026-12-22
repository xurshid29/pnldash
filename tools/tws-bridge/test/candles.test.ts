import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { CandleSaver } from "../src/candles.js";
import type { CandleHost } from "../src/candles.js";
import { BridgeError } from "../src/errors.js";
import type { Journal, JournalFields } from "../src/journal.js";
import type { Candle } from "../src/link.js";
import { TwsTimeoutError } from "../src/link.js";
import { until } from "./fake-tws.js";
import { rig } from "./harness.js";
import { ABCD, autoRig, iso, pull, RecordingJournal, tempDir, W0 } from "./scenes.js";

// The candle saver (`auto.saveCandles`, src/candles.ts): TWS's own one-minute candles of every
// stock that had a yellow POP, kept in files for the data. A read and a file, nothing else.

const MIN = 60_000;
const HOUR = 60 * MIN;
/** The test day in New York (EST, UTC−5): 04:00 and 20:00 there. */
const DAY = "2026-11-25";
const DAY_OPEN = Date.parse("2026-11-25T09:00:00Z");
const DAY_CLOSE = Date.parse("2026-11-26T01:00:00Z");

function bar(ms: number, close = 2.5, volume = 1000): Candle {
  return { t: ms / 1000, o: close - 0.01, h: close + 0.02, l: close - 0.02, c: close, v: volume, n: 12 };
}

/** A host that answers from a table and writes down what it was asked. */
class FakeHost implements CandleHost {
  readonly asked: Array<{ ticker: string; to: string }> = [];
  readonly answers = new Map<string, Candle[] | Error>();
  async autoCandles(ticker: string, endMs: number): Promise<Candle[]> {
    this.asked.push({ ticker, to: iso(endMs) });
    const answer = this.answers.get(ticker) ?? [];
    if (answer instanceof Error) throw answer;
    return answer;
  }
}

/** A journal that also hands back what a test puts in a day. */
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

function saver(t: TestContext, options: { journal?: Journal; host?: FakeHost; now?: number; perSweep?: number } = {}) {
  const host = options.host ?? new FakeHost();
  const journal = options.journal ?? new DayJournal();
  const clock = { now: options.now ?? W0 };
  const dir = tempDir(t, "candles");
  const made = new CandleSaver({ bridge: host, journal, dir, clock: () => clock.now, everyMs: 0, ...(options.perSweep === undefined ? {} : { perSweep: options.perSweep }) });
  return { saver: made, host, journal: journal as DayJournal, clock, dir };
}

const lines = (journal: { lines: JournalFields[] }) => journal.lines.filter((line) => line["type"] === "auto_candles");
const readFile = (dir: string, ticker: string) => JSON.parse(fs.readFileSync(path.join(dir, DAY, `${ticker}.json`), "utf8")) as Record<string, unknown>;

test("candles: a POP's stock is asked for three hours after it, once: two trading days up to then, in a file, with a line in the log", async (t) => {
  const s = saver(t);
  const two = [bar(W0), bar(W0 + MIN, 2.6, 5000)];
  s.host.answers.set("ABCD", two);
  s.saver.note("abcd", iso(W0));
  assert.deepEqual(s.saver.pending(), [{ day: DAY, ticker: "ABCD", end: iso(W0 + 3 * HOUR) }]);

  // Not before its window has ended (and a minute more, for its last candle).
  s.clock.now = W0 + 3 * HOUR;
  await s.saver.sweep();
  assert.deepEqual(s.host.asked, []);
  s.clock.now = W0 + 3 * HOUR + MIN;
  await s.saver.sweep();
  assert.deepEqual(s.host.asked, [{ ticker: "ABCD", to: iso(W0 + 3 * HOUR) }]);

  const file = readFile(s.dir, "ABCD");
  assert.deepEqual(
    { ticker: file["ticker"], day: file["day"], from: file["from"], to: file["to"], span: file["span"], columns: file["columns"], candles: file["candles"] },
    // `from` is the first candle TWS gave, `span` what was asked for: the day and the trading day before it
    { ticker: "ABCD", day: DAY, from: iso(W0), to: iso(W0 + 3 * HOUR), span: "2 trading days", columns: "t o h l c v n", candles: two.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v, b.n]) },
  );
  assert.deepEqual(lines(s.journal).map((line) => [line["ticker"], line["candles"], line["file"]]), [["ABCD", 2, path.join(DAY, "ABCD.json")]]);
  assert.deepEqual(s.saver.pending(), []);

  // Done is done: no second request, however often it looks.
  s.clock.now += HOUR;
  await s.saver.sweep();
  assert.equal(s.host.asked.length, 1);
});

test("candles: a later POP of the same stock grows its window and the file is written again; the window ends at 20:00 New York at the latest", async (t) => {
  const s = saver(t);
  s.saver.note("ABCD", iso(W0));
  s.clock.now = W0 + 3 * HOUR + MIN;
  await s.saver.sweep();
  assert.equal(s.host.asked.length, 1);

  // An earlier alert of it changes nothing; a later one does.
  s.saver.note("ABCD", iso(W0 - HOUR));
  assert.deepEqual(s.saver.pending(), []);
  s.saver.note("ABCD", iso(W0 + 2 * HOUR));
  assert.deepEqual(s.saver.pending(), [{ day: DAY, ticker: "ABCD", end: iso(W0 + 5 * HOUR) }]);
  await s.saver.sweep();
  assert.equal(s.host.asked.length, 1); // its new window has not ended
  s.clock.now = W0 + 5 * HOUR + MIN;
  await s.saver.sweep();
  assert.deepEqual(s.host.asked[1], { ticker: "ABCD", to: iso(W0 + 5 * HOUR) });
  assert.equal(readFile(s.dir, "ABCD")["to"], iso(W0 + 5 * HOUR));

  // A POP late in the after-hours: its candles end with the day.
  s.saver.note("WXYZ", iso(DAY_CLOSE - HOUR));
  assert.deepEqual(s.saver.pending(), [{ day: DAY, ticker: "WXYZ", end: iso(DAY_CLOSE) }]);
});

test("candles: a few at a time, the oldest window first", async (t) => {
  const s = saver(t, { perSweep: 2 });
  s.saver.note("CCCC", iso(W0 + 2 * MIN));
  s.saver.note("AAAA", iso(W0));
  s.saver.note("BBBB", iso(W0 + MIN));
  s.clock.now = W0 + 4 * HOUR;
  await s.saver.sweep();
  assert.deepEqual(s.host.asked.map((ask) => ask.ticker), ["AAAA", "BBBB"]);
  await s.saver.sweep();
  assert.deepEqual(s.host.asked.map((ask) => ask.ticker), ["AAAA", "BBBB", "CCCC"]);
});

test("candles: a failure is tried again after five minutes and three times at most; TWS being gone counts against nothing", async (t) => {
  const s = saver(t);
  s.host.answers.set("ABCD", new BridgeError(502, "tws_error", "TWS gave no candles for ABCD: HMDS query returned no data (code 162)"));
  s.saver.note("ABCD", iso(W0));
  s.clock.now = W0 + 3 * HOUR + MIN;
  await s.saver.sweep();
  assert.deepEqual(lines(s.journal).map((line) => [line["candles"], line["attempt"], line["gave_up"]]), [[null, 1, false]]);
  assert.match(String(lines(s.journal)[0]?.["error"]), /HMDS query returned no data \(code 162\)/);
  await s.saver.sweep(); // too soon
  assert.equal(s.host.asked.length, 1);
  s.clock.now += 5 * MIN;
  await s.saver.sweep();
  s.clock.now += 5 * MIN;
  await s.saver.sweep();
  assert.deepEqual(lines(s.journal).map((line) => [line["attempt"], line["gave_up"]]), [[1, false], [2, false], [3, true]]);
  s.clock.now += HOUR;
  await s.saver.sweep();
  assert.equal(s.host.asked.length, 3); // given up
  assert.deepEqual(s.saver.pending(), []);
  assert.equal(fs.existsSync(path.join(s.dir, DAY, "ABCD.json")), false);

  // TWS not connected: nothing is counted, and it is asked again when TWS is back.
  const d = saver(t);
  d.host.answers.set("WXYZ", new BridgeError(503, "tws_down", "TWS is not connected: no candles for WXYZ"));
  d.saver.note("WXYZ", iso(W0));
  d.clock.now = W0 + 3 * HOUR + MIN;
  for (let i = 0; i < 5; i++) await d.saver.sweep();
  assert.deepEqual(lines(d.journal), []);
  assert.equal(d.saver.pending().length, 1);
  d.host.answers.set("WXYZ", [bar(W0)]);
  await d.saver.sweep();
  assert.deepEqual(lines(d.journal).map((line) => line["candles"]), [1]);
});

test("candles: after a restart the log's POPs (gray ones too) and BKs of today and yesterday are still wanted; a file already on disk is not asked for again, one of an older build is", async (t) => {
  const journal = new DayJournal();
  journal.days.set(DAY, [
    { type: "auto_decision", ticker: "ABCD", alert_at: iso(W0) },
    { type: "auto_alert", ticker: "GRAY", alert_at: iso(W0), weak: true },
    // On-list gray 2T and 2T by hand are restored; off-Momentum ones are skipped so restarts do not flood TWS.
    { type: "auto_alert", stage: "t2", ticker: "G2ON", alert_at: iso(W0 + 4 * MIN), weak: true, off_list: false },
    { type: "auto_alert", stage: "t2", ticker: "G2OF", alert_at: iso(W0 + 4 * MIN), weak: true, off_list: true },
    { type: "auto_alert", stage: "t2h", ticker: "H2ON", alert_at: iso(W0 + 5 * MIN), weak: true, off_list: false },
    { type: "auto_alert", stage: "t2h", ticker: "H2OF", alert_at: iso(W0 + 5 * MIN), weak: true, off_list: true },
    { type: "auto_decision", ticker: "WXYZ", alert_at: iso(W0 + MIN) },
    // a BK's line (the BK channel): its stock's candles are wanted like a POP's
    { type: "auto_back", ticker: "BACK", alert_at: iso(W0 + 2 * MIN), stage: "back" },
    // POPs of another candle than the automation trades (auto.popCandleMinutes): the yellow one's stock is wanted, the gray one's not
    { type: "auto_recorded", ticker: "ONEM", alert_at: iso(W0 + 3 * MIN), candle_tf: "1", weak: false },
    { type: "auto_recorded", ticker: "ONEG", alert_at: iso(W0 + 3 * MIN), candle_tf: "1", weak: true },
  ]);
  journal.days.set("2026-11-24", [{ type: "auto_decision", ticker: "LATE", alert_at: "2026-11-24T20:30:00.000Z" }]);
  const s = saver(t, { journal, now: W0 + 4 * HOUR });
  // ABCD was saved before the restart.
  fs.mkdirSync(path.join(s.dir, DAY), { recursive: true });
  fs.writeFileSync(path.join(s.dir, DAY, "ABCD.json"), JSON.stringify({ ticker: "ABCD", to: iso(W0 + 3 * HOUR), span: "2 trading days", candles: [] }));
  // WXYZ's file is of the first build (the day from 04:00 only, no `span`): it does not count.
  fs.writeFileSync(path.join(s.dir, DAY, "WXYZ.json"), JSON.stringify({ ticker: "WXYZ", from: iso(DAY_OPEN), to: iso(W0 + MIN + 3 * HOUR), candles: [] }));
  // GRAY, a gray POP's stock, is wanted since 2026-12-02; on-list gray 2T / t2h too, off-list ones not.
  assert.deepEqual(
    s.saver.pending().map((job) => [job.day, job.ticker]),
    [["2026-11-24", "LATE"], [DAY, "GRAY"], [DAY, "WXYZ"], [DAY, "BACK"], [DAY, "ONEM"], [DAY, "G2ON"], [DAY, "H2ON"]],
  );
  await s.saver.sweep();
  assert.deepEqual(s.host.asked.map((ask) => ask.ticker), ["LATE", "GRAY"]);
  assert.equal(fs.existsSync(path.join(s.dir, "2026-11-24", "LATE.json")), true);
});

test("candles: the bridge asks TWS for one-minute trades of every session, two trading days up to the window's end, and keeps the candles before that end", async (t) => {
  const r = await rig(t);
  const end = W0 + 3 * HOUR;
  r.world.history.set("ABCD", [bar(DAY_OPEN - MIN), bar(DAY_OPEN), bar(W0, 2.6, 0), bar(end)]);
  const bars = await r.bridge.autoCandles("abcd", end);
  assert.deepEqual(bars.map((b) => [b.t, b.c, b.v]), [[(DAY_OPEN - MIN) / 1000, 2.5, 1000], [DAY_OPEN / 1000, 2.5, 1000], [W0 / 1000, 2.6, 0]]);
  const [call] = r.world.current.callsOf("reqHistoricalData");
  assert.deepEqual(call?.args.slice(1), [{ ...ABCD }, "20261125-12:30:00", "2 D", "1 min", "TRADES", 0, 2, false]);
  assert.deepEqual(r.world.allPlaced(), []); // a read: no order

  // TWS's refusal is told in its words; a stock it does not know is its own error.
  r.world.historyError.set("WXYZ", { code: 162, message: "Historical Market Data Service error message:HMDS query returned no data" });
  await assert.rejects(r.bridge.autoCandles("WXYZ", end), (err: unknown) => err instanceof BridgeError && err.code === "tws_error" && /HMDS query returned no data.*\(code 162\)/.test(err.message));
  await assert.rejects(r.bridge.autoCandles("NOPE", end), (err: unknown) => err instanceof BridgeError && err.code === "unknown_ticker");

  // No answer in time: the request is cancelled and the wait ends.
  await assert.rejects(r.link.candles({ ...ABCD, symbol: "QQQQ" } as never, end, "600 S", 30), TwsTimeoutError);
  assert.equal(r.world.current.callsOf("cancelHistoricalData").length, 1);

  // TWS gone: nothing is asked.
  r.world.drop();
  await until(() => !r.link.isReady(), "TWS gone");
  await assert.rejects(r.bridge.autoCandles("ABCD", end), (err: unknown) => err instanceof BridgeError && err.code === "tws_down");
});

test("candles: the automation tells of every cyan PULL it decides, skipped ones too; a listener that throws harms nothing", async (t) => {
  const heard: string[] = [];
  const a = await autoRig(t, { mode: "watch", spreadWaitMs: 20 });
  const { AutoTrader } = await import("../src/auto.js");
  const auto = new AutoTrader({
    config: a.config,
    bridge: a.bridge,
    journal: new RecordingJournal(),
    state: { auto: { mode: "watch" }, feed: null },
    saveState: () => undefined,
    feed: () => a.feed,
    clock: () => a.clock.now,
    spreadWaitMs: 20,
    onDecided: (decision) => {
      heard.push(`${decision.ticker} ${decision.action}`);
      throw new Error("a listener's own trouble");
    },
  });
  t.after(() => auto.close());
  auto.onSetup(pull(W0));
  auto.onSetup(pull(W0, { ticker: "PENY", price: 0.35, setup: { ema: 0.3 } }));
  auto.onSetup(pull(W0, { ticker: "wxyz", setup: { weak: true } }));
  auto.onSetup(pull(W0 + MIN, { ticker: "QQQQ", setup: { weak: true } }));
  await auto.idle();
  assert.deepEqual(heard, ["ABCD would_place", "PENY skipped"]);
  assert.equal(auto.status().today.weak_pulls, 2);
  assert.equal(auto.status().decisions.length, 2);
});
