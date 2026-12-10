import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { BridgeError } from "../src/errors.js";
import { FineCandleSaver } from "../src/fine-candles.js";
import type { FineCandleHost } from "../src/fine-candles.js";
import type { Journal, JournalFields } from "../src/journal.js";
import type { Candle } from "../src/link.js";
import { rig } from "./harness.js";
import { iso, tempDir, W0 } from "./scenes.js";

// The fine candle saver (`auto.saveFineCandles`, src/fine-candles.ts, 2026-12-04): TWS's 5-second candles of the hour
// around every yellow POP the automation bought or would have bought (five minutes before its alert to 55 after), kept in
// files for the data. The operator's "yes, lets save them": whether a tighter first stop holds is a question of the
// seconds after a buy, which one-minute candles do not show. A read and a file, nothing else.
//
// W0 is 04:30:00 New York on 2026-11-25.

const SEC = 1000;
const MIN = 60 * SEC;
const DAY = "2026-11-25";

function bar(ms: number, close = 2.5): Candle {
  return { t: ms / 1000, o: close - 0.01, h: close + 0.02, l: close - 0.02, c: close, v: 300, n: 4 };
}

class FakeHost implements FineCandleHost {
  readonly asked: Array<{ ticker: string; to: string }> = [];
  readonly answers = new Map<string, Candle[] | Error>();
  async autoFineCandles(ticker: string, endMs: number): Promise<Candle[]> {
    this.asked.push({ ticker, to: iso(endMs) });
    const answer = this.answers.get(ticker) ?? [];
    if (answer instanceof Error) throw answer;
    return answer;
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

function saver(t: TestContext, options: { journal?: DayJournal; host?: FakeHost; dir?: string; now?: number } = {}) {
  const host = options.host ?? new FakeHost();
  const journal = options.journal ?? new DayJournal();
  const clock = { now: options.now ?? W0 };
  const dir = options.dir ?? tempDir(t, "candles-5s");
  const made = new FineCandleSaver({ bridge: host, journal, dir, clock: () => clock.now, everyMs: 0 });
  return { saver: made, host, journal, clock, dir };
}

const lines = (journal: DayJournal) => journal.lines.filter((line) => line["type"] === "auto_fine_candles");
const readFile = (dir: string, name: string) => JSON.parse(fs.readFileSync(path.join(dir, DAY, name), "utf8")) as Record<string, unknown>;

test("fine candles: a POP's hour is asked for 55 minutes after its alert, once; the file holds from five minutes before the alert, with a line in the log", async (t) => {
  const s = saver(t);
  // TWS gives the whole hour up to the window's end: its first five minutes are from before the window
  const early = bar(W0 - 6 * MIN);
  const kept = [bar(W0 - 5 * MIN), bar(W0 + 5 * SEC, 2.6), bar(W0 + 54 * MIN, 2.9)];
  s.host.answers.set("ABCD", [early, ...kept]);
  s.saver.note("abcd", iso(W0));
  assert.deepEqual(s.saver.pending(), [{ day: DAY, ticker: "ABCD", end: iso(W0 + 55 * MIN) }]);

  s.clock.now = W0 + 55 * MIN; // not before the window has ended, and a minute more
  await s.saver.sweep();
  assert.deepEqual(s.host.asked, []);
  s.clock.now = W0 + 56 * MIN;
  await s.saver.sweep();
  assert.deepEqual(s.host.asked, [{ ticker: "ABCD", to: iso(W0 + 55 * MIN) }]);

  const file = readFile(s.dir, "ABCD-043000.json");
  assert.deepEqual(
    { ticker: file["ticker"], day: file["day"], alert_at: file["alert_at"], from: file["from"], to: file["to"], source: file["source"], columns: file["columns"], candles: file["candles"] },
    {
      ticker: "ABCD",
      day: DAY,
      alert_at: iso(W0),
      from: iso(W0 - 5 * MIN),
      to: iso(W0 + 55 * MIN),
      source: "TWS, 5 secs, trades, every session",
      columns: "t o h l c v n",
      candles: kept.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v, b.n]),
    },
  );
  assert.deepEqual(lines(s.journal).map((line) => [line["ticker"], line["alert_at"], line["candles"], line["file"]]), [["ABCD", iso(W0), 3, path.join(DAY, "ABCD-043000.json")]]);
  assert.deepEqual(s.saver.pending(), []);
  s.clock.now += 60 * MIN;
  await s.saver.sweep();
  assert.equal(s.host.asked.length, 1); // done is done
});

test("fine candles: each POP of a stock has its own hour and its own file; the same alert twice is one", async (t) => {
  const s = saver(t);
  s.host.answers.set("ABCD", [bar(W0)]);
  s.saver.note("ABCD", iso(W0));
  s.saver.note("ABCD", iso(W0));
  s.saver.note("ABCD", iso(W0 + 9 * MIN + 3 * SEC));
  assert.equal(s.saver.pending().length, 2);
  s.clock.now = W0 + 70 * MIN;
  await s.saver.sweep();
  assert.deepEqual(s.host.asked.map((a) => a.to), [iso(W0 + 55 * MIN), iso(W0 + 64 * MIN + 3 * SEC)]);
  assert.deepEqual(fs.readdirSync(path.join(s.dir, DAY)).sort(), ["ABCD-043000.json", "ABCD-043903.json"]);
});

test("fine candles: a request that fails is tried again five minutes later, three times in all; TWS not connected counts for nothing", async (t) => {
  const s = saver(t);
  s.saver.note("ABCD", iso(W0));
  s.clock.now = W0 + 56 * MIN;
  s.host.answers.set("ABCD", new BridgeError(503, "tws_down", "TWS is not connected"));
  await s.saver.sweep();
  assert.deepEqual([s.host.asked.length, lines(s.journal).length], [1, 0]);

  s.host.answers.set("ABCD", new BridgeError(502, "tws_error", "TWS gave no 5-second candles for ABCD: no data (code 162)"));
  await s.saver.sweep();
  await s.saver.sweep(); // too soon after the failure
  assert.equal(s.host.asked.length, 2);
  for (let i = 0; i < 4; i += 1) {
    s.clock.now += 5 * MIN;
    await s.saver.sweep();
  }
  assert.equal(s.host.asked.length, 4); // the one that counted for nothing, then three tries
  assert.deepEqual(lines(s.journal).map((line) => [line["candles"], line["attempt"], line["gave_up"]]), [
    [null, 1, false],
    [null, 2, false],
    [null, 3, true],
  ]);
  assert.deepEqual(s.saver.pending(), []);
});

test("fine candles: after a restart the log's bought and would-buy POPs are taken up again, the skipped ones not, and a file already there is not asked for twice", async (t) => {
  const journal = new DayJournal();
  journal.days.set(DAY, [
    { type: "auto_decision", ticker: "ABCD", alert_at: iso(W0), action: "placed" },
    { type: "auto_decision", ticker: "WXYZ", alert_at: iso(W0 + MIN), action: "would_place" },
    { type: "auto_decision", ticker: "QQQQ", alert_at: iso(W0 + 2 * MIN), action: "skipped" },
    { type: "auto_alert", ticker: "PENY", alert_at: iso(W0), weak: true },
    { type: "auto_back", ticker: "EEEE", alert_at: iso(W0), action: "would_place" },
    // POPs of another candle than the automation trades (auto.popCandleMinutes): the yellow one's hour is wanted
    { type: "auto_recorded", ticker: "ONEM", alert_at: iso(W0 + 3 * MIN), candle_tf: "1", weak: false },
    { type: "auto_recorded", ticker: "ONEG", alert_at: iso(W0 + 3 * MIN), candle_tf: "1", weak: true },
  ]);
  const dir = tempDir(t, "candles-5s");
  fs.mkdirSync(path.join(dir, DAY), { recursive: true });
  fs.writeFileSync(path.join(dir, DAY, "ABCD-043000.json"), "{}");
  const s = saver(t, { journal, dir, now: W0 + 90 * MIN });
  assert.deepEqual(s.saver.pending().map((job) => job.ticker), ["WXYZ", "ONEM"]);
  s.host.answers.set("WXYZ", [bar(W0 + MIN)]);
  await s.saver.sweep();
  assert.deepEqual(s.host.asked.map((a) => a.ticker), ["WXYZ", "ONEM"]);
});

test("fine candles: the bridge asks TWS for an hour of 5-second candles of trades, every session, up to the instant", async (t) => {
  const r = await rig(t);
  const end = W0 + 55 * MIN;
  r.world.history.set("ABCD", [
    { t: (end - 10 * SEC) / 1000, o: 2.5, h: 2.6, l: 2.4, c: 2.55, v: 800, n: 9 },
    { t: end / 1000, o: 2.55, h: 2.6, l: 2.5, c: 2.6, v: 100, n: 2 }, // the candle that starts at the instant is not of the hour before it
  ]);
  const candles = await r.bridge.autoFineCandles("abcd", end);
  assert.deepEqual(candles.map((c) => c.t), [(end - 10 * SEC) / 1000]);
  const [call] = r.world.current.callsOf("reqHistoricalData");
  assert.deepEqual(call?.args.slice(3), ["3600 S", "5 secs", "TRADES", 0, 2, false]);
});
