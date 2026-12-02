import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { candleMsOf } from "../src/auto.js";
import type { AutoDecision } from "../src/auto.js";
import type { Config } from "../src/config.js";
import type { FeedSetup } from "../src/feed.js";
import { FileJournal } from "../src/journal.js";
import { TOKEN } from "./harness.js";
import { autoRig, boughtAll, endedUnfilled, iso, knowMoreTickers, pop, RecordingJournal, soldAtTarget, taken, tempDir, W0 } from "./scenes.js";
import type { AutoRig, AutoRigOptions } from "./scenes.js";

// The BK on 3-minute candles (2026-12-02). The operator moves the 1-minute alert to 3-minute candles
// for the BK measured in research/ema-vwap/bk_close_study.py and tf_switch_study.py ("lets build
// this"): any BK (after a gray POP too), bought only when its candle closed above the basis (script
// v55's "The touch's close above the basis", `| at close`), at that close + 0.5%, with the POP's exit,
// and a stock may be bought again once its last BK is over. Four switches: `auto.backAnyPop`,
// `auto.backNeedClose`, `auto.backExit` "pop", `auto.backPerTicker`.
//
// The default BK here: ABCD, its POP (gray) at 2.50, then three 3-minute candles later a BACK that
// touched the line at 2.40 and closed at 2.45 above the basis. With the ask at 2.47 the buy is from
// the close: BUY LMT 2.46 (2.45 + 0.5%), $400 = 162 shares, the take-profit for a quarter at +10% of
// 2.45 and the stop at −10% of it.

const SEC = 1000;
const MIN = 60 * SEC;

let count = 0;

/** A POP of the 3-minute alert: gray (weak) unless `yellow`, its candle green. */
function pop3(at: number, yellow = false, overrides: Partial<FeedSetup> = {}): FeedSetup {
  const base = pop(at, overrides);
  return { ...base, setup: { ...base.setup, candle_tf: "3", body_pct: 3.2, ...(yellow ? {} : { weak: true }) } };
}

/** A BACK of the 3-minute alert sent at its candle's close: ABCD closed 2.45, touched 2.40, three candles after its POP. */
function back3(at: number, overrides: Partial<FeedSetup> = {}, fields: Record<string, unknown> = {}): FeedSetup {
  count += 1;
  return {
    id: `bk3-${count}`,
    ticker: "ABCD",
    at: iso(at),
    stage: "back",
    price: 2.45,
    mode: "quiet",
    why: "weak",
    setup: { weak: true, candle_tf: "3", vol_x: 2.6, ran_pct: 14.5, bb_w: 23.4, bb_over: 4.1, body_pct: 3.2, since_n: 3, touched: 2.4, at_close: true, ...fields },
    ...overrides,
  };
}

type Rig = AutoRig & { log: RecordingJournal };

const AS_SET = (config: Config): void => {
  config.auto.backWatch = true;
  config.auto.backBuy = true;
  config.auto.backNeedGreenPop = true;
  config.auto.backMaxBandWidthPct = 0;
  config.auto.backAnyPop = true;
  config.auto.backNeedClose = true;
  config.auto.backExit = "pop";
  config.auto.backPerTicker = 5;
  // the operator's POP exit
  config.auto.takeProfitPct = 10;
  config.auto.takeProfitPortion = 0.25;
  config.auto.stopPct = 10;
  config.auto.stopToEntryAtPct = 10;
};

async function rig(t: TestContext, options: AutoRigOptions = {}, set: (config: Config) => void = () => undefined): Promise<Rig> {
  const log = new RecordingJournal();
  const a = await autoRig(t, {
    mode: "on",
    journal: log,
    world: knowMoreTickers,
    ...options,
    config: (config) => {
      AS_SET(config);
      set(config);
    },
  });
  return { ...a, log };
}

function verdict(decision: AutoDecision | undefined): [string, string] | undefined {
  return decision === undefined ? undefined : [decision.action, decision.reason];
}
const PLACED: [string, string] = ["placed", "placed"];

/** The gray POP, then its BK nine minutes (three 3-minute candles) later with the ask at `ask`. */
async function grayThenBack(a: Rig, ask = 2.47, fields: Record<string, unknown> = {}, overrides: Partial<FeedSetup> = {}): Promise<AutoDecision | undefined> {
  assert.equal(await a.send(pop3(a.clock.now)), undefined, "a gray POP is no decision of the POPs'");
  a.clock.now += 9 * MIN;
  a.world.asks.set("ABCD", ask);
  return a.send(back3(a.clock.now, overrides, fields));
}

test("back close: the alert's candle: candle_tf read as minutes, seconds or hours; the 1-minute alert's when it says none", () => {
  assert.deepEqual(
    [{ candle_tf: "3" }, { candle_tf: "1" }, { candle_tf: "45S" }, { candle_tf: "1H" }, { candle_tf: " 2 " }, {}, { candle_tf: "x" }, { candle_tf: 3 }, { candle_tf: "0" }].map(candleMsOf),
    [180_000, 60_000, 45_000, 3_600_000, 120_000, 60_000, 60_000, 60_000, 60_000],
  );
});

test("back close: after a gray POP, a BK sent at its 3m candle's close is bought from that close + 0.5%, with the POP's exit: a quarter at +10%, the stop at −10%", async (t) => {
  const a = await rig(t);
  const decision = await grayThenBack(a);
  assert.deepEqual([verdict(decision), decision?.order_id, decision?.at_close, decision?.pop_price], [PLACED, 1000, true, 2.5]);
  assert.equal(decision?.text, "BK: buys at up to 2.46 (0.5% over the close 2.45): 162 shares ($400), take-profit 2.70 for 40 of them, stop 2.20, waits 1 min; 3 candles after its POP at 2.50");
  const record = a.bridge.orders().find((order) => order.order_id === 1000);
  assert.deepEqual(
    [record?.asked.stage, record?.sent.limit, record?.sent.qty, record?.sent.take_profit_qty, record?.sent.take_profit, record?.sent.stop],
    ["back", 2.46, 162, 40, 2.7, 2.2],
  );
  const sent = a.world.allPlaced();
  assert.deepEqual(
    sent.map((p) => [p.id, p.order.action, p.order.orderType, p.order.totalQuantity, p.order.lmtPrice, p.order.tif]),
    [
      [1000, "BUY", "LMT", 162, 2.46, "GTD"],
      [1001, "SELL", "LMT", 40, 2.7, "GTC"],
      [1002, "SELL", "STP LMT", 162, 2.13, "GTC"],
    ],
  );
  // The ask under the close: from the ask, as the line's rule does.
  const b = await rig(t);
  const under = await grayThenBack(b, 2.41);
  assert.match(String(under?.text), /^BK: buys at up to 2\.42 \(0\.5% over the ask 2\.41, under the close 2\.45\)/);
  // The status names the switches.
  const status = a.auto.status().back;
  assert.deepEqual([status.any_pop, status.need_close, status.exit, status.per_ticker], [true, true, "pop", 5]);
});

test("back close: the rule — a BACK sent at the touch is skipped; the gap to its POP counts 3-minute candles; the level, not the close, must be under the POP", async (t) => {
  const a = await rig(t);
  await a.send(pop3(a.clock.now));
  for (const ticker of ["WXYZ", "QQQQ", "EEEE", "FFFF"]) await a.send(pop3(a.clock.now, false, { ticker }));
  a.clock.now += 9 * MIN;
  for (const ticker of ["ABCD", "WXYZ", "QQQQ", "EEEE", "FFFF"]) a.world.asks.set(ticker, 2.47);

  const atTouch = await a.send(back3(a.clock.now, { ticker: "WXYZ", price: 2.4 }, { at_close: false }));
  assert.deepEqual(
    [verdict(atTouch), atTouch?.text],
    [["skipped", "not_at_close"], `BK: it was not sent at its candle's close above the basis (script v55's "The touch's close above the basis" must be in the alert)`],
  );
  // Nine minutes for three candles: on the 1-minute alert's candles that is too long a gap, on 3-minute ones it is not.
  const oneMinute = await a.send(back3(a.clock.now, { ticker: "QQQQ" }, { candle_tf: undefined }));
  assert.deepEqual(verdict(oneMinute), ["skipped", "no_pop"]);
  assert.match(String(oneMinute?.text), /the last POP of QQQQ it heard came 9 min before, and the alert says 3 candles/);
  // Closed back over its POP's 2.50, the dip at 2.40 under it: a BK.
  const overPop = await a.send(back3(a.clock.now, { ticker: "EEEE", price: 2.55 }));
  assert.deepEqual(verdict(overPop), PLACED);
  // The dip itself not under the POP: no BK.
  const highDip = await a.send(back3(a.clock.now, { ticker: "FFFF", price: 2.56 }, { touched: 2.52 }));
  assert.deepEqual([verdict(highDip), highDip?.text], [["skipped", "above_pop"], "BK: the level it touched 2.52 is not under its POP's 2.50"]);
  // The green rule still holds for a gray POP's BK.
  const red = await a.send(back3(a.clock.now, {}, { body_pct: -0.4 }));
  assert.deepEqual(verdict(red), ["skipped", "not_green"]);
});

test("back close: without backAnyPop a gray POP's BK is left alone as before; without backNeedClose a touch BK is bought from its line", async (t) => {
  const a = await rig(t, {}, (config) => (config.auto.backAnyPop = false));
  assert.equal(await grayThenBack(a), undefined);
  assert.deepEqual(a.log.ofType("auto_back"), []);
  const b = await rig(t, {}, (config) => (config.auto.backNeedClose = false));
  await b.send(pop3(b.clock.now));
  b.clock.now += 9 * MIN;
  b.world.asks.set("ABCD", 2.47);
  const touch = await b.send(back3(b.clock.now, { price: 2.4 }, { at_close: false }));
  assert.deepEqual([verdict(touch), touch?.at_close], [PLACED, false]);
  assert.match(String(touch?.text), /\(0\.5% over the line 2\.40\)/);
});

test("back close: several a stock — the next BK of a stock only once its last one is over; one that ended unfilled does not count; then the limit", async (t) => {
  const a = await rig(t, {}, (config) => (config.auto.backPerTicker = 2));
  assert.deepEqual(verdict(await grayThenBack(a)), PLACED);
  taken(a, 1000);
  // While the first waits: busy.
  a.clock.now += 20 * SEC;
  const busy = await a.send(back3(a.clock.now, {}, { since_n: 4 }));
  assert.deepEqual([verdict(busy), busy?.text], [["skipped", "ticker_busy"], "BK: the BK channel's last trade of ABCD is not over yet"]);
  // It fills; while it holds: busy.
  boughtAll(a, 1000, 2.46);
  const holding = await a.send(back3(a.clock.now, {}, { since_n: 4 }));
  assert.deepEqual(verdict(holding), ["skipped", "ticker_busy"]);
  // It sells: the next BK of the stock is bought.
  soldAtTarget(a, 1000, 2.7);
  a.clock.now += 3 * MIN;
  await a.send(pop3(a.clock.now));
  a.clock.now += 6 * MIN;
  const second = await a.send(back3(a.clock.now, {}, { since_n: 2 }));
  assert.deepEqual([verdict(second), second?.order_id], [PLACED, 1003]);
  // That one ends unfilled: it gives its place back, so a third is bought, which makes two that count.
  taken(a, 1003);
  a.clock.now += MIN + SEC;
  endedUnfilled(a, 1003);
  const third = await a.send(back3(a.clock.now, {}, { since_n: 2 }));
  assert.deepEqual([verdict(third), third?.order_id], [PLACED, 1006]);
  taken(a, 1006);
  boughtAll(a, 1006, 2.45);
  soldAtTarget(a, 1006, 2.7);
  const fourth = await a.send(back3(a.clock.now, {}, { since_n: 3 }));
  assert.deepEqual(
    [verdict(fourth), fourth?.text],
    [["skipped", "ticker_done"], "BK: the BK channel already took ABCD 2 times today (the limit is 2)"],
  );
});

test("back close: Watch only says what it would buy from the close, and counts a stock's BKs against the limit alone", async (t) => {
  const a = await rig(t, { mode: "watch" }, (config) => (config.auto.backPerTicker = 2));
  const first = await grayThenBack(a);
  assert.deepEqual(verdict(first), ["would_place", "would_place"]);
  assert.equal(first?.text, "BK: would buy at up to 2.46 (0.5% over the close 2.45): 162 shares ($400), take-profit 2.70 for 40 of them, stop 2.20; 3 candles after its POP at 2.50");
  const second = await a.send(back3(a.clock.now, {}, { since_n: 4 }));
  assert.deepEqual(verdict(second), ["would_place", "would_place"]);
  const third = await a.send(back3(a.clock.now, {}, { since_n: 4 }));
  assert.deepEqual(verdict(third), ["skipped", "ticker_done"]);
  assert.deepEqual(a.world.allPlaced(), []);
});

test("back close: after a restart a gray POP heard before it still stands for its BK", async (t) => {
  const dir = tempDir(t, "back-close-restart");
  let current: AutoRig | undefined;
  const journalOf = (): FileJournal => new FileJournal(dir, () => current?.clock.now ?? W0, [TOKEN]);
  current = await autoRig(t, { journal: journalOf(), world: knowMoreTickers, config: AS_SET });
  const a = current;
  assert.equal(await a.send(pop3(W0)), undefined);
  const line = (await import("node:fs")).readdirSync(dir).length;
  assert.ok(line > 0);
  a.auto.close();

  current = await autoRig(t, { journal: journalOf(), world: knowMoreTickers, now: W0 + 9 * MIN, config: AS_SET });
  const b = current;
  assert.equal(b.auto.status().today.weak_pops, 1);
  b.world.asks.set("ABCD", 2.47);
  const decision = await b.send(back3(b.clock.now));
  assert.deepEqual([verdict(decision), decision?.pop_price], [PLACED, 2.5]);
});
