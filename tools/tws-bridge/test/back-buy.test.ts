import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { AutoDecision } from "../src/auto.js";
import type { Config } from "../src/config.js";
import type { FeedSetup } from "../src/feed.js";
import { FileJournal } from "../src/journal.js";
import { ExitWatch } from "../src/watch.js";
import { sleep, until } from "./fake-tws.js";
import { TOKEN } from "./harness.js";
import { autoRig, boughtAll, changes, endedUnfilled, iso, knowMoreTickers, pop, RecordingJournal, taken, tempDir, W0 } from "./scenes.js";
import type { AutoRig, AutoRigOptions } from "./scenes.js";

// The BK channel buys (`auto.backBuy`, 2026-12-01). The operator: "lets build it then", after the
// channel had been built to watch; their answers for the buy: "At once, ask + 3%", and the POP's
// exit; and "BK should not replace POPs, it should work in parallel, as a second profit channel".
// Then: "one rule, maybe can be applied only to BKs, that POP should be green candle only"
// (`auto.backNeedGreenPop`, the alert's `body`, script v54).
//
// With `backBuy` on and the automation On, a BK that passes its rule is bought at once: a limit at
// the live ask + 3%, good for 60 s (IB cancels it then), never more than 6% above the BACK alert's
// price, with the POP's take-profit and stop measured from the ask, and the POP's exit watch. Its
// orders carry `asked.stage: "back"` and are counted apart from the POPs'.
//
// The default BK here: ABCD at 2.40, three candles after its POP at 2.50 (placed first, as order
// 1000: a stop entry, its exits 1001 and 1002). With the ask at 2.42 the BK's buy is order 1003:
// BUY LMT 160 @ 2.49 (2.42 + 3%, $400), good till 60 s after it was sent; take-profit 2.90 (+20% of
// the ask) for 80 of them (1004); stop 2.17 / 2.10 (−10% of the ask) for all 160 (1005).

const SEC = 1000;
const MIN = 60 * SEC;
const ABCD_CONID = 111;

let backCount = 0;

/** A BACK as the feed hands it over: ABCD at 2.40, its POP's readings (a narrow band, a green candle), `since 3`. */
function back(at: number, overrides: Partial<FeedSetup> = {}, fields: Record<string, unknown> = {}): FeedSetup {
  backCount += 1;
  return {
    id: `bkb-${backCount}`,
    ticker: "ABCD",
    at: iso(at),
    stage: "back",
    price: 2.4,
    mode: "notify",
    why: null,
    setup: { vol_x: 34.5, tv_rv1: 48210, ran_pct: 12.4, bb_w: 5.4, bb_over: 1.8, body_pct: 3.2, since_n: 3, touched: 2.4, ...fields },
    ...overrides,
  };
}

type Rig = AutoRig & { log: RecordingJournal };

/** The automation On with the BK channel buying, writing a journal that keeps every line. */
async function buying(t: TestContext, options: AutoRigOptions = {}, set: (config: Config) => void = () => undefined): Promise<Rig> {
  const log = new RecordingJournal();
  const a = await autoRig(t, {
    mode: "on",
    journal: log,
    world: knowMoreTickers,
    ...options,
    config: (config) => {
      config.auto.backWatch = true;
      config.auto.backBuy = true;
      set(config);
    },
  });
  return { ...a, log };
}

function verdict(decision: AutoDecision | undefined): [string, string] | undefined {
  return decision === undefined ? undefined : [decision.action, decision.reason];
}

const PLACED: [string, string] = ["placed", "placed"];
const WOULD: [string, string] = ["would_place", "would_place"];

/** The POP and its BK three minutes later, with the ask at `ask` when the BK is bought: the BK's decision. */
async function popThenBack(a: Rig, ask: number | null = 2.42, fields: Record<string, unknown> = {}): Promise<AutoDecision | undefined> {
  assert.deepEqual(verdict(await a.send(pop(a.clock.now))), PLACED);
  taken(a, 1000);
  a.clock.now += 3 * MIN;
  if (ask !== null) a.world.asks.set("ABCD", ask);
  return a.send(back(a.clock.now, {}, fields));
}

test("back buys: On with backBuy: a limit at the live ask + 3%, good for 60 s, with the POP's exits measured from the ask; the POP's order is left as it was", async (t) => {
  const a = await buying(t);
  const decision = await popThenBack(a);
  const words =
    "buys at up to 2.49 (the ask 2.42 + 3%): 160 shares ($400), take-profit 2.90 for 80 of them, stop 2.17, waits 1 min; " +
    "3 candles after its POP at 2.50";
  assert.deepEqual(
    [decision?.action, decision?.reason, decision?.mode, decision?.order_id, decision?.text, decision?.stage, decision?.pop_price],
    ["placed", "placed", "on", 1003, `BK: ${words}`, "back", 2.5],
  );
  // `trigger` is the price it was priced from: the ask.
  assert.deepEqual(decision?.plan, { trigger: 2.42, limit: 2.49, qty: 160, take_profit: 2.9, stop: 2.17, good_until: iso(a.clock.now + MIN) });

  // What went to TWS: a limit buy good till its time, then the bracket's two exits, as a click's.
  const sent = a.world.allPlaced().slice(3);
  assert.deepEqual(
    sent.map((p) => [p.id, p.order.action, p.order.orderType, p.order.totalQuantity, p.order.lmtPrice, p.order.auxPrice, p.order.tif, p.order.parentId]),
    [
      [1003, "BUY", "LMT", 160, 2.49, undefined, "GTD", 0],
      [1004, "SELL", "LMT", 80, 2.9, undefined, "GTC", 1003],
      [1005, "SELL", "STP LMT", 160, 2.1, 2.17, "GTC", 1003],
    ],
  );
  assert.equal(sent[0]?.order.goodTillDate, "20261125-09:34:00");
  assert.deepEqual(sent.map((p) => p.order.outsideRth), [true, true, true]);
  // The POP's stop entry: not changed, not cancelled.
  assert.deepEqual(a.world.allModified(), []);
  assert.deepEqual(a.world.current.callsOf("cancelOrder"), []);

  // On the book: an order of the automation for a BACK, a buy now with an end of its own.
  const record = a.bridge.orders().find((order) => order.order_id === 1003);
  assert.deepEqual(
    [record?.source, record?.asked.stage, record?.asked.alert_price, record?.entry, record?.sent.good_until, record?.sent.price_from, record?.note],
    ["auto", "back", 2.4, "now", iso(a.clock.now + MIN), "ask", null],
  );
  const placedLine = a.log.ofType("order_placed").find((line) => line["order_id"] === 1003);
  assert.equal(placedLine?.["good_till_date"], "20261125-09:34:00");
  assert.ok(a.said.some((line) => /^auto BK order 1003 ABCD: buy 160 @ 2\.49, until /.test(line)), a.said.join("\n"));

  // The two channels' counts: the POP's buy waits on the POPs' side, the BK's on its own.
  const status = a.auto.status();
  assert.deepEqual([status.today.placed, status.today.waiting], [1, 1]);
  assert.deepEqual([status.back.buy, status.back.placed, status.back.waiting, status.back.trades, status.back.would_place], [true, 1, 1, 0, 0]);
  assert.deepEqual(a.log.ofType("auto_back").map((line) => [line["action"], line["order_id"]]), [["placed", 1003]]);
});

test("back buys: no ask from TWS in time: priced from the alert's price, and it says so", async (t) => {
  const a = await buying(t);
  const decision = await popThenBack(a, null);
  assert.deepEqual(verdict(decision), PLACED);
  assert.equal(
    decision?.text,
    "BK: buys at up to 2.47 (no ask from TWS: the alert's 2.40 + 3%): 161 shares ($400), take-profit 2.88 for 80 of them, stop 2.16, waits 1 min; 3 candles after its POP at 2.50",
  );
  const record = a.bridge.orders().find((order) => order.order_id === 1003);
  assert.deepEqual([record?.sent.limit, record?.sent.price_from], [2.47, "alert"]);
  assert.match(String(record?.note), /priced from the alert/);
});

test("back buys: an ask that has run more than 6% past the alert: nothing is bought, and the stock's next BK may be", async (t) => {
  const a = await buying(t);
  // 2.60 + 3% = 2.68: 11.7% above the alert's 2.40.
  const ran = await popThenBack(a, 2.6);
  assert.deepEqual(verdict(ran), ["skipped", "chase"]);
  assert.equal(ran?.text, "BK: price has run 11.7% past the alert (limit 2.68 against the alert's 2.40; maxChasePct is 6)");
  assert.equal(a.world.allPlaced().length, 3);
  // At the edge: 2.48 + 3% = 2.55, 6.25% … over. 2.47 + 3% = 2.54, 5.8%: bought.
  a.clock.now += 20 * SEC;
  a.world.asks.set("ABCD", 2.47);
  const next = await a.send(back(a.clock.now, {}, { since_n: 3 }));
  assert.deepEqual([verdict(next), next?.plan?.limit], [PLACED, 2.54]);
});

test("back buys: Watch only, and On with backBuy off, still only say what they would buy", async (t) => {
  const watch = await buying(t, { mode: "watch" });
  await watch.send(pop(W0));
  watch.clock.now += 3 * MIN;
  watch.world.asks.set("ABCD", 2.42);
  const would = await watch.send(back(watch.clock.now));
  assert.deepEqual([verdict(would), would?.plan?.limit], [WOULD, 2.47]);
  assert.deepEqual(watch.world.allPlaced(), []);

  const off = await buying(t, {}, (config) => (config.auto.backBuy = false));
  const decision = await popThenBack(off);
  assert.deepEqual([verdict(decision), decision?.mode], [WOULD, "on"]);
  assert.equal(off.world.allPlaced().length, 3);
  assert.equal(off.auto.status().back.would_place, 1);
});

test("back buys: in parallel with the POPs: a BK beside a POP buy of the same stock, a POP beside a BK order, and neither channel's count holds the other's", async (t) => {
  const a = await buying(t);
  assert.deepEqual(verdict(await popThenBack(a)), PLACED); // POP 1000 waits, BK 1003 waits, both ABCD

  // The POP's buy runs out unfilled; a second POP of ABCD comes while the BK's order still works:
  // the BK's order does not make it "an order already working" for the POP channel.
  endedUnfilled(a, 1000);
  a.clock.now += 30 * SEC;
  const second = await a.send(pop(a.clock.now));
  assert.deepEqual([verdict(second), second?.order_id], [PLACED, 1006]);
  taken(a, 1006);

  // The BK fills: a trade and a position of the BK channel, none of the POPs'.
  a.clock.now += SEC;
  boughtAll(a, 1003, 2.43);
  let status = a.auto.status();
  assert.deepEqual([status.today.placed, status.today.trades, status.today.waiting, status.today.held], [2, 0, 1, 0]);
  assert.deepEqual([status.back.placed, status.back.trades, status.back.waiting, status.back.held], [1, 1, 0, 1]);

  // The second POP's buy fills too: each channel holds its own position of the same stock.
  boughtAll(a, 1006, 2.7);
  status = a.auto.status();
  assert.deepEqual([status.today.trades, status.today.held, status.back.trades, status.back.held], [1, 1, 1, 1]);

  // The BK channel took ABCD today: its next BACK is not bought, whatever the POPs did.
  a.clock.now += MIN;
  a.world.asks.set("ABCD", 2.46);
  const again = await a.send(back(a.clock.now, { price: 2.45 }, { since_n: 1 }));
  assert.deepEqual([verdict(again), again?.text], [["skipped", "ticker_done"], "BK: the BK channel already took ABCD today"]);
});

test("back buys: each channel fills its own range: the POPs' last trade cancels the POPs' waiting buys and leaves the BK's", async (t) => {
  // $400 a range: one trade a range for each channel.
  const a = await buying(t, {}, (config) => (config.auto.windows = [{ start: "04:00", end: "05:00", amountUsd: 400, budgetUsd: 400 }]));
  for (const [ticker, id] of [["ABCD", 1000], ["WXYZ", 1003], ["QQQQ", 1006]] as const) {
    assert.deepEqual(verdict(await a.send(pop(a.clock.now, { ticker }))), PLACED, ticker);
    taken(a, id);
  }
  a.clock.now += 3 * MIN;
  a.world.asks.set("QQQQ", 2.42);
  const bk = await a.send(back(a.clock.now, { ticker: "QQQQ" }));
  assert.deepEqual([verdict(bk), bk?.order_id], [PLACED, 1009]);
  taken(a, 1009);
  // The BK channel's one is taken (it waits): its next BK is over the range's number.
  a.world.asks.set("WXYZ", 2.42);
  const over = await a.send(back(a.clock.now, { ticker: "WXYZ" }));
  assert.deepEqual([verdict(over), over?.text], [["skipped", "day_full"], "BK: 1 of 1 BK taken in this range (04:00–05:00)"]);

  // ABCD's POP buy fills: the POPs' range has its trade, and the POPs' waiting buys are cancelled. Not the BK's.
  a.clock.now += SEC;
  boughtAll(a, 1000);
  await until(() => a.world.current.callsOf("cancelOrder").length === 2, "the POPs' waiting buys cancelled");
  assert.deepEqual(a.world.current.callsOf("cancelOrder").map((call) => call.args[0]), [1003, 1006]);
  const [full] = a.log.ofType("auto_range_full");
  assert.deepEqual([full?.["trades"], full?.["cancelled"], "channel" in (full ?? {})], [1, [1003, 1006], false]);
});

test("back buys: a BK buy that ends unfilled at its time is noted as expired, and gives back its place and its ticker", async (t) => {
  const a = await buying(t);
  assert.deepEqual(verdict(await popThenBack(a)), PLACED);
  taken(a, 1003);
  assert.equal(a.auto.status().back.waiting, 1);
  // IB cancels it at its time.
  a.clock.now += MIN + SEC;
  endedUnfilled(a, 1003);
  const record = a.bridge.orders().find((order) => order.order_id === 1003);
  assert.match(String(record?.note), /^expired unfilled at /);
  assert.equal(a.log.ofType("entry_expired").length, 1);
  assert.deepEqual([a.auto.status().back.waiting, a.auto.status().back.placed], [0, 1]);
  // The stock's next BK is bought.
  a.world.asks.set("ABCD", 2.38);
  const next = await a.send(back(a.clock.now, { price: 2.36 }, { since_n: 5 }));
  assert.deepEqual([verdict(next), next?.order_id], [PLACED, 1006]);
});

test("back buys: switching away from On cancels a BK buy still waiting, as it does a POP's", async (t) => {
  const a = await buying(t);
  assert.deepEqual(verdict(await popThenBack(a)), PLACED);
  taken(a, 1003);
  a.auto.setMode({ mode: "watch" });
  assert.deepEqual(a.world.current.callsOf("cancelOrder").map((call) => call.args[0]).sort(), [1000, 1003]);
});

test("back buys: the POP's exit watch tends a BK's position: the stop to the entry once the bid is 10% above the cost", async (t) => {
  const a = await buying(t);
  const watch = new ExitWatch({ auto: a.config.auto, bridge: a.bridge, link: a.link, journal: a.log, clock: () => a.clock.now, idleLookMs: 5 });
  t.after(() => watch.close());
  assert.deepEqual(verdict(await popThenBack(a)), PLACED);
  taken(a, 1003);
  a.clock.now += SEC;
  boughtAll(a, 1003, 2.43);
  a.clock.now += SEC;
  await until(() => a.world.streams().some((stream) => stream.conId === ABCD_CONID), "the watch's quote stream");
  // +10% of the cost 2.43 is 2.673.
  a.world.bids.set("ABCD", 2.68);
  a.world.tick(ABCD_CONID, "bid", 2.68);
  await until(() => a.log.ofType("auto_stop").length === 1, "the stop to the entry");
  const [moved] = a.log.ofType("auto_stop");
  assert.deepEqual([moved?.["order_id"], moved?.["why"], moved?.["stop"], moved?.["qty"]], [1003, "to_entry", 2.43, 160]);
  assert.deepEqual(changes(a.world.current), [[1005, 160, 2.35, 2.43]]);
  await sleep(20);
});

test("back buys: the green POP rule: a BK whose POP candle did not close green is not bought; without the reading it says what is missing", async (t) => {
  const a = await buying(t, {}, (config) => (config.auto.backNeedGreenPop = true));
  assert.equal(a.auto.status().back.need_green_pop, true);
  await a.send(pop(a.clock.now));
  taken(a, 1000);
  for (const ticker of ["WXYZ", "QQQQ", "EEEE"]) await a.send(pop(a.clock.now, { ticker }));
  a.clock.now += 3 * MIN;
  for (const ticker of ["ABCD", "WXYZ", "QQQQ", "EEEE"]) a.world.asks.set(ticker, 2.42);

  const red = await a.send(back(a.clock.now, { ticker: "WXYZ" }, { body_pct: -1.2 }));
  assert.deepEqual([verdict(red), red?.text], [["skipped", "not_green"], "BK: its POP's candle was not green (it closed -1.2% against its open)"]);
  const flat = await a.send(back(a.clock.now, { ticker: "QQQQ" }, { body_pct: 0 }));
  assert.deepEqual(verdict(flat), ["skipped", "not_green"]);
  const blind = await a.send(back(a.clock.now, { ticker: "EEEE" }, { body_pct: undefined }));
  assert.deepEqual(
    [verdict(blind), blind?.text],
    [["skipped", "not_green"], "BK: the alert does not say whether its POP's candle was green (script v54 must be in the 1-minute alert)"],
  );
  const green = await a.send(back(a.clock.now, {}, { body_pct: 0.01 }));
  assert.deepEqual([verdict(green), green?.body_pct], [PLACED, 0.01]);
  // Off (the default), the reading is not asked for.
  const b = await buying(t);
  assert.deepEqual(verdict(await popThenBack(b, 2.42, { body_pct: -3 })), PLACED);
});

test("back buys: after a restart the BK's order comes back from the log on its own side: its place and its ticker held, the POPs' counts without it", async (t) => {
  const dir = tempDir(t, "back-buy-restart");
  let current: AutoRig | undefined;
  const journalOf = (): FileJournal => new FileJournal(dir, () => current?.clock.now ?? W0, [TOKEN]);
  const withBuy = (config: Config): void => {
    config.auto.backWatch = true;
    config.auto.backBuy = true;
  };
  current = await autoRig(t, { journal: journalOf(), config: withBuy });
  const a = current;
  assert.deepEqual(verdict(await a.send(pop(W0))), PLACED);
  taken(a, 1000);
  a.clock.now += 3 * MIN;
  a.world.asks.set("ABCD", 2.42);
  assert.deepEqual(verdict(await a.send(back(a.clock.now))), PLACED);
  taken(a, 1003);
  a.auto.close();

  current = await autoRig(t, { journal: journalOf(), now: a.clock.now + 10 * SEC, config: withBuy });
  const b = current;
  const status = b.auto.status();
  assert.deepEqual([status.today.placed, status.today.waiting], [1, 1]);
  assert.deepEqual([status.back.placed, status.back.waiting, status.back.would_place], [1, 1, 0]);
  assert.deepEqual(
    status.decisions.map((d) => [d.stage ?? "pop", d.action, d.order_id]),
    [
      ["back", "placed", 1003],
      ["pop", "placed", 1000],
    ],
  );
  b.world.asks.set("ABCD", 2.42);
  const again = await b.send(back(b.clock.now, { price: 2.41 }, { since_n: 4 }));
  assert.deepEqual(verdict(again), ["skipped", "ticker_done"]);
  assert.deepEqual(b.world.allPlaced(), []);
});
