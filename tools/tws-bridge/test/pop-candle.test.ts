import assert from "node:assert/strict";
import { test } from "node:test";
import type { AutoDecision } from "../src/auto.js";
import type { Config } from "../src/config.js";
import type { FeedSetup } from "../src/feed.js";
import { FileJournal } from "../src/journal.js";
import { TOKEN } from "./harness.js";
import { autoRig, iso, knowMoreTickers, pop, RecordingJournal, tempDir, W0 } from "./scenes.js";
import type { AutoRig, AutoRigOptions } from "./scenes.js";
import type { TestContext } from "node:test";

// The candle the automation trades (`auto.popCandleMinutes`, 2026-12-10). The operator wants an entry by the POP candle's
// delta measured on real 1-minute alerts ("yes, let's do that"), which needs a 1-minute POP alert running beside the
// 3-minute one the automation trades and the 5-second candles around its POPs. With a candle named, an alert of another
// candle is for the data alone: a POP is written down (`auto_recorded`) and the candle savers are told of a yellow one;
// a BACK is passed over. No order comes of it in any mode, and it uses up nothing of the day.
//
// W0 is 04:30:00 New York on 2026-11-25, inside the rig's range.

const SEC = 1000;
const MIN = 60 * SEC;

let count = 0;

/** A yellow POP of the alert on `tf`-minute candles (`undefined`: an alert that names no candle, the 1-minute one's). */
function popOf(tf: string | undefined, at: number, overrides: Partial<FeedSetup> = {}, fields: Record<string, unknown> = {}): FeedSetup {
  const base = pop(at, overrides);
  return { ...base, setup: { ...base.setup, ...(tf === undefined ? {} : { candle_tf: tf }), ran_pct: 14.5, body_pct: 3.2, pop_high: 2.52, ...fields } };
}

/** A BACK of the alert on `tf`-minute candles, three candles after its POP. */
function backOf(tf: string, at: number, overrides: Partial<FeedSetup> = {}): FeedSetup {
  count += 1;
  return {
    id: `bk-${tf}-${count}`,
    ticker: "ABCD",
    at: iso(at),
    stage: "back",
    price: 2.45,
    mode: "quiet",
    why: null,
    setup: { candle_tf: tf, vol_x: 34.5, ran_pct: 14.5, body_pct: 3.2, since_n: 3, touched: 2.4, at_close: true },
    ...overrides,
  };
}

interface Rig extends AutoRig {
  log: RecordingJournal;
  told: Array<[string, string]>;
  decided: AutoDecision[];
}

async function rig(t: TestContext, options: AutoRigOptions = {}, set: (config: Config) => void = () => undefined): Promise<Rig> {
  const log = new RecordingJournal();
  const told: Array<[string, string]> = [];
  const decided: AutoDecision[] = [];
  const a = await autoRig(t, {
    mode: "on",
    journal: log,
    world: knowMoreTickers,
    onRecordedPop: (ticker, alertAt) => void told.push([ticker, alertAt]),
    onDecided: (decision) => void decided.push(decision),
    ...options,
    config: (config) => {
      config.auto.popCandleMinutes = 3;
      set(config);
    },
  });
  return { ...a, log, told, decided };
}

const linesOf = (a: Rig, type: string) => a.log.lines.filter((line) => line["type"] === type);
const verdict = (d: AutoDecision | undefined): [string, string] | undefined => (d === undefined ? undefined : [d.action, d.reason]);

test("pop candle: On, a yellow 1-minute POP in the range is written down and nothing else: no decision, no order, no count; the candle savers are told", async (t) => {
  const a = await rig(t);
  const one = popOf("1", W0);
  assert.equal(await a.send(one), undefined);
  assert.deepEqual(a.world.allPlaced(), []);
  assert.deepEqual(a.bridge.allOrders(), []);
  assert.deepEqual(a.world.streams(), []);
  const status = a.auto.status();
  assert.deepEqual([status.decisions.length, status.today.strong_pops, status.today.weak_pops, status.today.placed], [0, 0, 0, 0]);
  assert.equal(status.rule.pop_candle_minutes, 3);
  assert.deepEqual(linesOf(a, "auto_decision"), []);
  assert.deepEqual(linesOf(a, "auto_alert"), []);
  const recorded = linesOf(a, "auto_recorded");
  assert.equal(recorded.length, 1);
  assert.deepEqual(
    [recorded[0]?.["alert_id"], recorded[0]?.["ticker"], recorded[0]?.["alert_at"], recorded[0]?.["candle_tf"], recorded[0]?.["weak"], recorded[0]?.["price"]],
    [one.id, "ABCD", iso(W0), "1", false, 2.5],
  );
  assert.deepEqual([recorded[0]?.["ran_pct"], recorded[0]?.["pop_high"], recorded[0]?.["vol_x"], recorded[0]?.["body_pct"]], [14.5, 2.52, 34.5, 3.2]);
  assert.deepEqual(a.told, [["ABCD", iso(W0)]]);
  assert.deepEqual(a.decided, []);
  assert.equal(a.said.filter((line) => /another candle/.test(line)).length, 1);
});

test("pop candle: the 3-minute POP of the same stock is bought afterwards as if the 1-minute one had not come", async (t) => {
  const a = await rig(t);
  await a.send(popOf("1", W0));
  a.clock.now += MIN;
  const decision = await a.send(popOf("3", a.clock.now));
  assert.deepEqual(verdict(decision), ["placed", "placed"]);
  assert.equal(a.world.allPlaced().length, 3);
  const status = a.auto.status();
  assert.deepEqual([status.decisions.length, status.today.strong_pops, status.today.placed], [1, 1, 1]);
  // …and a 1-minute POP after it is still only written down
  a.clock.now += MIN;
  assert.equal(await a.send(popOf("1", a.clock.now, { ticker: "WXYZ" })), undefined);
  assert.equal(a.world.allPlaced().length, 3);
  assert.equal(linesOf(a, "auto_recorded").length, 2);
  // the console line comes once a day
  assert.equal(a.said.filter((line) => /another candle/.test(line)).length, 1);
});

test("pop candle: an alert that names no candle is the 1-minute one's; a gray POP of another candle is written down and nobody is told", async (t) => {
  const a = await rig(t);
  assert.equal(await a.send(popOf(undefined, W0)), undefined);
  assert.equal(await a.send(popOf("1", W0, { ticker: "WXYZ" }, { weak: true })), undefined);
  const recorded = linesOf(a, "auto_recorded");
  assert.deepEqual(recorded.map((line) => [line["ticker"], line["candle_tf"], line["weak"]]), [["ABCD", null, false], ["WXYZ", "1", true]]);
  assert.deepEqual(a.told, [["ABCD", iso(W0)]]);
  assert.deepEqual([a.auto.status().today.weak_pops, a.auto.status().today.strong_pops], [0, 0]);
  assert.deepEqual(a.world.allPlaced(), []);
});

test("pop candle: with the spread rule on, no quote is asked for a POP of another candle", async (t) => {
  const a = await rig(t, {}, (config) => (config.auto.maxSpreadPct = 5));
  assert.equal(await a.send(popOf("1", W0)), undefined);
  assert.deepEqual(a.world.streams(), []);
  assert.deepEqual(a.world.instances.flatMap((ib) => ib.callsOf("reqMktData")), []);
});

test("pop candle: Watch only writes the same line and imagines no buy; with the setting at 0 every candle is decided as before", async (t) => {
  const w = await rig(t, { mode: "watch" });
  assert.equal(await w.send(popOf("1", W0)), undefined);
  assert.equal(linesOf(w, "auto_recorded").length, 1);
  assert.deepEqual(linesOf(w, "auto_decision"), []);

  const any = await rig(t, {}, (config) => (config.auto.popCandleMinutes = 0));
  assert.deepEqual(verdict(await any.send(popOf("1", W0))), ["placed", "placed"]);
  assert.deepEqual(verdict(await any.send(popOf("3", W0, { ticker: "WXYZ" }))), ["placed", "placed"]);
  assert.deepEqual(linesOf(any, "auto_recorded"), []);
  assert.deepEqual(any.told, []);

  // the candle named is the one traded, whichever it is
  const oneMin = await rig(t, {}, (config) => (config.auto.popCandleMinutes = 1));
  assert.equal(await oneMin.send(popOf("3", W0)), undefined);
  assert.deepEqual(verdict(await oneMin.send(popOf("1", W0, { ticker: "WXYZ" }))), ["placed", "placed"]);
});

test("pop candle: the BK channel passes over a BACK of another candle, and a 1-minute POP is no POP for a 3-minute BACK", async (t) => {
  const a = await rig(t, {}, (config) => {
    config.auto.backWatch = true;
    config.auto.backAnyPop = true;
    config.auto.backNeedClose = true;
  });
  await a.send(popOf("1", W0));
  a.clock.now += 3 * MIN;
  a.world.asks.set("ABCD", 2.47);
  // the 1-minute alert's BACK: not the BK channel's, no line
  assert.equal(await a.send(backOf("1", a.clock.now)), undefined);
  assert.deepEqual(linesOf(a, "auto_back"), []);
  // the 3-minute alert's BACK: judged, and the 1-minute POP is not the POP it needs
  a.clock.now += 6 * MIN;
  const bk = await a.send(backOf("3", a.clock.now));
  assert.deepEqual(verdict(bk), ["skipped", "no_pop"]);
  assert.deepEqual(a.world.allPlaced(), []);
});

test("pop candle: after a restart a replayed 1-minute POP is not written down again", async (t) => {
  const dir = tempDir(t, "pop-candle-restart");
  let now = W0;
  const journalOf = (): FileJournal => new FileJournal(dir, () => now, [TOKEN]);
  const set = (config: Config): void => void (config.auto.popCandleMinutes = 3);
  const told: Array<[string, string]> = [];
  const a = await autoRig(t, { journal: journalOf(), config: set, onRecordedPop: (ticker, at) => void told.push([ticker, at]) });
  const one = popOf("1", W0);
  await a.send(one);
  a.auto.close();
  assert.equal(told.length, 1);

  now = W0 + 10 * SEC;
  const b = await autoRig(t, { journal: journalOf(), now, config: set, onRecordedPop: (ticker, at) => void told.push([ticker, at]) });
  b.auto.onSetup({ ...one });
  await b.auto.idle();
  assert.equal(told.length, 1);
  assert.equal(journalOf().readDay("2026-11-25").filter((line) => line["type"] === "auto_recorded").length, 1);
  assert.deepEqual(b.world.allPlaced(), []);
  // a new one is written down, and the day's console line is not said twice
  await b.send(popOf("1", now, { ticker: "WXYZ" }));
  assert.equal(journalOf().readDay("2026-11-25").filter((line) => line["type"] === "auto_recorded").length, 2);
  assert.equal(b.said.filter((line) => /another candle/.test(line)).length, 0);
});

// 2026-12-12: the operator trades on the 1-minute chart and has the plan read the 1-minute alert
// (`popCandleMinutes` 1). The collectors that follow a yellow POP whatever the plan decides (the
// 5-second hour, the delta entry watch) were fed only by POPs of another candle: now by these too.

test("pop candle: a yellow POP of the candle the plan trades is told to the collectors before it is decided, with its readings; a gray one and one of another candle are not", async (t) => {
  const yellow: Array<[string, string, string | null, number | null, number | null]> = [];
  const order: string[] = [];
  const a = await rig(
    t,
    {
      mode: "watch",
      onYellowPop: (ticker, at, p) => {
        yellow.push([ticker, at, p.candle_tf, p.price, p.pop_high]);
        order.push("yellow");
      },
      onDecided: () => void order.push("decided"),
    },
    (config) => (config.auto.popCandleMinutes = 1),
  );
  const one = popOf("1", W0);
  const decision = await a.send(one);
  assert.equal(decision?.action, "would_place");
  assert.deepEqual(yellow, [["ABCD", one.at, "1", one.price, 2.52]]);
  assert.deepEqual(order, ["yellow", "decided"]);
  assert.deepEqual(a.told, []); // not a POP of another candle

  // a gray one: counted and left, as before
  await a.send(popOf("1", W0 + 60_000, { ticker: "WXYZ" }, { weak: true }));
  // the 3-minute alert's: another candle now, written down
  const three = popOf("3", W0 + 120_000, { ticker: "EFGH" });
  await a.send(three);
  assert.equal(yellow.length, 1);
  assert.deepEqual(a.told, [["EFGH", three.at]]);
  assert.deepEqual(a.world.allPlaced(), []);
});

test("pop candle: a listener of the yellow POPs that throws does not stop the decision", async (t) => {
  const a = await rig(
    t,
    {
      mode: "watch",
      onYellowPop: () => {
        throw new Error("a collector failed");
      },
    },
    (config) => (config.auto.popCandleMinutes = 0),
  );
  assert.equal((await a.send(popOf("1", W0)))?.action, "would_place");
});
