import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { AutoDecision } from "../src/auto.js";
import type { Config } from "../src/config.js";
import type { FeedSetup } from "../src/feed.js";
import { FileJournal } from "../src/journal.js";
import { until } from "./fake-tws.js";
import { TOKEN } from "./harness.js";
import { autoRig, HOUR_END, iso, knowMoreTickers, pop, RecordingJournal, taken, tempDir, W0 } from "./scenes.js";
import type { AutoRig, AutoRigOptions } from "./scenes.js";

// The BK channel (`auto.backWatch`, 2026-12-01). The operator: "I want to add our BKs to our
// automation, or as a separate automation tool … it must be within 10 candles only after the
// yellow POPs; it must be below its POP alert; exit rule can be the same as POP", and then: "BK
// should not replace POPs, it should work in parallel, as a second profit channel. For now, we
// will watch them, and collect data". So: a BACK alert is judged by its own rule beside the POPs,
// written down as `auto_back`, and nothing is placed for it in any mode; no POP decision, count or
// order changes because of one.
//
// The default BK here: ABCD at 2.40, touching the line at 2.40, three candles after its POP at 2.50,
// out of a band 5.4% wide. What it would send: a limit 0.5% over the line (2.41), 165 shares ($400),
// the BK's own exits from the line: take-profit 2.57 (+7%) for all of them, stop 2.28 (−5%).

const SEC = 1000;
const MIN = 60 * SEC;

let backCount = 0;

/** A BACK as the feed hands it over: ABCD at 2.40, with its POP's readings and its own `since` and `touched`. */
function back(at: number, overrides: Partial<FeedSetup> = {}, fields: Record<string, unknown> = {}): FeedSetup {
  backCount += 1;
  return {
    id: `back-${backCount}`,
    ticker: "ABCD",
    at: iso(at),
    stage: "back",
    price: 2.4,
    mode: "notify",
    why: null,
    setup: { vol_x: 34.5, tv_rv1: 48210, tv_rv5: 11975, ran_pct: 12.4, bb_w: 5.4, bb_over: 1.8, body_pct: 3.2, since_n: 3, touched: 2.4, ...fields },
    ...overrides,
  };
}

type Rig = AutoRig & { log: RecordingJournal };

/** The automation with the BK channel on (Watch only unless told), writing a journal that keeps every line. */
async function watching(t: TestContext, options: AutoRigOptions = {}, set: (config: Config) => void = () => undefined): Promise<Rig> {
  const log = new RecordingJournal();
  const a = await autoRig(t, {
    mode: "watch",
    journal: log,
    world: knowMoreTickers,
    ...options,
    config: (config) => {
      config.auto.backWatch = true;
      set(config);
    },
  });
  return { ...a, log };
}

function verdict(decision: AutoDecision | undefined): [string, string] | undefined {
  return decision === undefined ? undefined : [decision.action, decision.reason];
}

const WOULD: [string, string] = ["would_place", "would_place"];
/** `GET /auto`'s `back` with the default rule, the channel on and nothing done yet. */
const BACK_STATUS = {
  watch: true,
  buy: false,
  max_candles: 10,
  max_band_width_pct: 9.6,
  need_green_pop: false,
  any_pop: false,
  need_close: false,
  exit: "back",
  per_ticker: 1,
  trail_steps: [],
  limit_pct: 0.5,
  take_profit_pct: 7,
  stop_pct: 5,
  valid_sec: 60,
  max_chase_pct: 6,
  would_place: 0,
  placed: 0,
  trades: 0,
  waiting: 0,
  held: 0,
};
const skipped = (reason: string): [string, string] => ["skipped", reason];
const backLines = (log: RecordingJournal) => log.ofType("auto_back");
const bkSaid = (a: Rig) => a.said.filter((line) => / BK( |:)/.test(line));

test("back: a BACK within 10 candles of a yellow POP, under the POP's price, out of a narrow band: it would buy; a line in the log, one on the console, nothing placed", async (t) => {
  const a = await watching(t);
  const popAt = a.clock.now;
  await a.send(pop(popAt));
  a.clock.now += 3 * MIN;
  const alert = back(a.clock.now);
  const decision = await a.send(alert);
  const words = "would buy at up to 2.41 (0.5% over the line 2.40): 165 shares ($400), take-profit 2.57, stop 2.28; 3 candles after its POP at 2.50";
  assert.deepEqual(decision, {
    at: iso(a.clock.now),
    alert_id: alert.id,
    alert_at: alert.at,
    ticker: "ABCD",
    price: 2.4,
    vol_x: 34.5,
    rvol1: 48210,
    rvol5: 11975,
    ran_pct: 12.4,
    on_list: null,
    list_rvol1: null,
    bb_w: 5.4,
    bb_over: 1.8,
    body_pct: 3.2,
    pop_high: null,
    mode: "watch",
    action: "would_place",
    reason: "would_place",
    text: `BK: ${words}`,
    order_id: null,
    // `trigger` is the price it was worked out from (Watch only: the alert's); it would wait 60 s
    plan: { trigger: 2.4, limit: 2.41, qty: 165, take_profit: 2.57, stop: 2.28, good_until: iso(a.clock.now + MIN) },
    stage: "back",
    since_n: 3,
    touched: 2.4,
    at_close: false,
    pop_price: 2.5,
    pop_at: iso(popAt),
  });

  // Its own line in the log, with everything the decision has; the POP's line is the only `auto_decision`.
  const [line] = backLines(a.log);
  assert.equal(backLines(a.log).length, 1);
  assert.deepEqual({ ...line }, { type: "auto_back", ...decision });
  assert.equal(a.log.ofType("auto_decision").length, 1);
  assert.deepEqual(bkSaid(a), [`auto ABCD BK 2.40: ${words}`]);

  // GET /auto: the BK is in the day's list (newest first) and in its own count; the POPs' counts do not know it.
  const status = a.auto.status();
  assert.deepEqual(status.back, { ...BACK_STATUS, would_place: 1 });
  assert.deepEqual(status.decisions.map((d) => d.stage ?? "pop"), ["back", "pop"]);
  assert.deepEqual([status.today.strong_pops, status.today.weak_pops, status.today.waiting], [1, 0, 1]);
  assert.deepEqual(a.world.allPlaced(), []);
});

test("back: its three rules: within the candles, after a yellow POP the helper heard, under that POP's price; and the band its POP came out of", async (t) => {
  const a = await watching(t);
  for (const ticker of ["ABCD", "WXYZ", "EEEE", "FFFF", "GGGG", "HHHH", "IIII"]) await a.send(pop(W0, { ticker }));
  await a.send(pop(W0, { ticker: "PENY", setup: { vol_x: 3, weak: true } })); // a gray POP

  a.clock.now = W0 + 2 * MIN;
  const now = (): number => a.clock.now;
  // Under its POP's alert: the same price is not under it.
  const same = await a.send(back(now(), { ticker: "FFFF", price: 2.5 }, { since_n: 2 }));
  assert.deepEqual(verdict(same), skipped("above_pop"));
  assert.equal(same?.text, "BK: its price 2.50 is not under its POP's 2.50");
  assert.deepEqual(verdict(await a.send(back(now(), { ticker: "GGGG", price: 2.62 }, { since_n: 2 }))), skipped("above_pop"));
  // The band: wider than the limit, and no reading at all.
  const wide = await a.send(back(now(), { ticker: "HHHH" }, { since_n: 2, bb_w: 9.7 }));
  assert.deepEqual([verdict(wide), wide?.text], [skipped("wide_band"), "BK: its POP's band was 9.7% wide (the limit is 9.6%)"]);
  const blind = await a.send(back(now(), { ticker: "IIII" }, { since_n: 2, bb_w: undefined }));
  assert.deepEqual([verdict(blind), blind?.text], [skipped("wide_band"), "BK: the alert does not say how wide its POP's band was (the limit is 9.6%)"]);
  // …and a skipped BK takes nothing: the stock's next one, at the limit itself, is taken.
  assert.deepEqual(verdict(await a.send(back(now(), { ticker: "HHHH" }, { since_n: 2, bb_w: 9.6 }))), WOULD);
  // No yellow POP heard: none at all, and a gray one.
  const orphan = await a.send(back(now(), { ticker: "QQQQ" }, { since_n: 2 }));
  assert.deepEqual([verdict(orphan), orphan?.text], [skipped("no_pop"), "BK: the helper heard no yellow POP of QQQQ before it today"]);
  assert.deepEqual([orphan?.pop_price, orphan?.pop_at], [null, null]);
  assert.deepEqual(verdict(await a.send(back(now(), { ticker: "PENY", price: 0.9 }, { since_n: 2 }))), skipped("no_pop"));
  // The BACK of a gray POP is left alone as the gray POP is: no decision, no line.
  const lines = backLines(a.log).length;
  assert.equal(await a.send(back(now(), { ticker: "PENY", price: 0.9 }, { since_n: 2, weak: true })), undefined);
  assert.equal(backLines(a.log).length, lines);
  // An alert that does not say how many candles after its POP it came.
  assert.deepEqual(verdict(await a.send(back(now(), { ticker: "QQQQ" }, { since_n: undefined }))), skipped("no_since"));

  // Ten candles is within, eleven is not.
  a.clock.now = W0 + 10 * MIN;
  assert.deepEqual(verdict(await a.send(back(now(), {}, { since_n: 10 }))), WOULD);
  a.clock.now = W0 + 11 * MIN;
  const far = await a.send(back(now(), { ticker: "WXYZ" }, { since_n: 11 }));
  assert.deepEqual([verdict(far), far?.text], [skipped("far"), "BK: it came 11 candles after its POP (the limit is 10)"]);

  // The POP it follows was not heard: the last one the helper knows is far older than the alert's count says.
  a.clock.now = W0 + 20 * MIN;
  const stale = await a.send(back(now(), { ticker: "EEEE" }, { since_n: 3 }));
  assert.deepEqual(verdict(stale), skipped("no_pop"));
  assert.equal(
    stale?.text,
    "BK: the helper did not hear the POP it follows (the last yellow POP of EEEE it heard came 20 min before, and the alert says 3 candles)",
  );
  // Two candles of slack: a BK that says 3 candles and comes 5 minutes after the POP is still its own.
  await a.send(pop(now(), { ticker: "EEEE" }));
  a.clock.now += 5 * MIN;
  assert.deepEqual(verdict(await a.send(back(now(), { ticker: "EEEE" }, { since_n: 3 }))), WOULD);

  assert.equal(a.auto.status().back.would_place, 3);
  assert.deepEqual(a.world.allPlaced(), []);
});

test("back: the rule's numbers are the config's: the candles, the band (0 = no such rule), the limit over the line and the exits", async (t) => {
  const a = await watching(t, {}, (config) => {
    config.auto.backMaxCandles = 5;
    config.auto.backMaxBandWidthPct = 0;
    config.auto.backLimitPct = 0;
    config.auto.backTakeProfitPct = 10;
    config.auto.backStopPct = 4;
  });
  await a.send(pop(W0));
  await a.send(pop(W0, { ticker: "WXYZ" }));
  a.clock.now = W0 + 6 * MIN;
  assert.deepEqual(verdict(await a.send(back(a.clock.now, { ticker: "WXYZ" }, { since_n: 6 }))), skipped("far"));
  // No band rule: an alert with no reading is taken; with no offset the limit is the line itself; the exits are +10% / −4%.
  const taken = await a.send(back(a.clock.now, {}, { since_n: 5, bb_w: undefined }));
  assert.deepEqual(verdict(taken), WOULD);
  assert.deepEqual(taken?.plan, { trigger: 2.4, limit: 2.4, qty: 166, take_profit: 2.64, stop: 2.3, good_until: iso(a.clock.now + MIN) });
  assert.deepEqual(a.auto.status().back, {
    ...BACK_STATUS,
    max_candles: 5,
    max_band_width_pct: 0,
    limit_pct: 0,
    take_profit_pct: 10,
    stop_pct: 4,
    would_place: 1,
  });
});

test("back: the POP's hours and floor, by the BK's own time and price; a late alert and one without a price", async (t) => {
  const a = await watching(t, { now: HOUR_END - 2 * MIN });
  await a.send(pop(a.clock.now));
  // The range closed between the POP and its BK: skipped, written down, and nothing on the console.
  a.clock.now = HOUR_END + 30 * SEC;
  const closed = await a.send(back(a.clock.now));
  assert.deepEqual(verdict(closed), skipped("outside_hours"));
  assert.equal(backLines(a.log).length, 1);
  assert.deepEqual(bkSaid(a), []);

  const b = await watching(t);
  await b.send(pop(W0));
  await b.send(pop(W0, { ticker: "PENY", price: 0.52 }));
  await b.send(pop(W0, { ticker: "WXYZ" }));
  b.clock.now = W0 + 3 * MIN;
  const cheap = await b.send(back(b.clock.now, { ticker: "PENY", price: 0.49 }));
  assert.deepEqual([verdict(cheap), cheap?.text], [skipped("under_min_price"), "BK: its price 0.4900 is under the floor of 0.5000"]);
  assert.deepEqual(bkSaid(b), ["auto PENY BK 0.4900: its price 0.4900 is under the floor of 0.5000"]);
  const late = await b.send(back(b.clock.now - 2 * MIN));
  assert.deepEqual([verdict(late), late?.text], [skipped("late"), "BK: it reached the helper 120 s after the alert (the limit is 60 s)"]);
  assert.deepEqual(verdict(await b.send(back(b.clock.now, { ticker: "WXYZ", price: null }))), skipped("no_price"));
  assert.equal(b.auto.status().back.would_place, 0);
});

test("back: its own one a ticker a day and its own count of a range's trades; the POPs' buys, slots and counts are no business of it, nor its of theirs", async (t) => {
  const a = await watching(t);
  // The POP would be bought (Watch only: a buy imagined waiting five minutes), and so would its BK.
  assert.deepEqual(verdict(await a.send(pop(W0))), WOULD);
  a.clock.now = W0 + 2 * MIN;
  assert.deepEqual(verdict(await a.send(back(a.clock.now, {}, { since_n: 2 }))), WOULD);
  assert.deepEqual([a.auto.status().today.strong_pops, a.auto.status().today.waiting, a.auto.status().back.would_place], [1, 1, 1]);

  // The POP's imagined buy ran out unfilled: the stock's next POP is free for the POP channel, BK or no BK…
  a.clock.now = W0 + 6 * MIN;
  assert.deepEqual(verdict(await a.send(pop(a.clock.now))), WOULD);
  // …and that POP's BK is not: the BK channel took ABCD once today.
  a.clock.now += MIN;
  const again = await a.send(back(a.clock.now, { price: 2.45 }, { since_n: 1 }));
  assert.deepEqual([verdict(again), again?.text], [skipped("ticker_done"), "BK: the BK channel already took ABCD today"]);

  // Four more stocks fill the POPs' five waiting buys; the sixth POP has no slot, and is a POP all the same.
  for (const ticker of ["WXYZ", "QQQQ", "EEEE", "FFFF"]) assert.deepEqual(verdict(await a.send(pop(a.clock.now, { ticker }))), WOULD);
  assert.deepEqual(verdict(await a.send(pop(a.clock.now, { ticker: "GGGG" }))), skipped("no_slot"));
  a.clock.now += 2 * MIN;
  for (const ticker of ["WXYZ", "QQQQ", "EEEE", "FFFF"]) {
    assert.deepEqual(verdict(await a.send(back(a.clock.now, { ticker }, { since_n: 2 }))), WOULD, ticker);
  }
  // Five BKs is what the range's budget pays for ($2,000 at $400): the sixth is over, by the BK's own count.
  const over = await a.send(back(a.clock.now, { ticker: "GGGG" }, { since_n: 2 }));
  assert.deepEqual([verdict(over), over?.text], [skipped("day_full"), "BK: 5 of 5 BKs taken in this range (04:00–05:00)"]);

  // The POPs go on as if no BK had come: seven decided, and once the imagined buys have run out, the next is taken.
  const status = a.auto.status();
  assert.deepEqual([status.today.strong_pops, status.back.would_place], [7, 5]);
  a.clock.now = W0 + 13 * MIN;
  assert.deepEqual(verdict(await a.send(pop(a.clock.now, { ticker: "HHHH" }))), WOULD);
  assert.deepEqual(a.world.allPlaced(), []);
});

test("back: with the automation On and backBuy off (the default), the POP's buy is placed as ever and nothing is placed, changed or cancelled for a BK", async (t) => {
  const a = await watching(t, { mode: "on" });
  const bought = await a.send(pop(W0));
  assert.deepEqual(verdict(bought), ["placed", "placed"]);
  taken(a, bought?.order_id ?? Number.NaN);
  const placed = a.world.allPlaced().length;
  const before = structuredClone(a.bridge.orders());
  const today = structuredClone(a.auto.status().today);

  a.clock.now = W0 + 2 * MIN;
  const decision = await a.send(back(a.clock.now, {}, { since_n: 2 }));
  assert.deepEqual([verdict(decision), decision?.mode, decision?.order_id], [WOULD, "on", null]);
  assert.match(String(decision?.text), /^BK: would buy at up to 2\.41 \(0\.5% over the line 2\.40\)/);
  // Not one more order, no change to one, no cancel; the POP's order stands as it stood.
  assert.equal(a.world.allPlaced().length, placed);
  assert.deepEqual(a.world.allModified(), []);
  assert.deepEqual(a.world.current.callsOf("cancelOrder"), []);
  assert.deepEqual(a.bridge.orders(), before);
  assert.deepEqual(a.auto.status().today, today);
});

test("back: off unless config.json turns it on, and nothing with the automation Off", async (t) => {
  const log = new RecordingJournal();
  const a = await autoRig(t, { mode: "watch", journal: log });
  assert.equal(a.config.auto.backWatch, false);
  await a.send(pop(W0));
  a.clock.now = W0 + 2 * MIN;
  assert.equal(await a.send(back(a.clock.now, {}, { since_n: 2 })), undefined);
  assert.deepEqual(log.ofType("auto_back"), []);
  assert.deepEqual(a.auto.status().back, { ...BACK_STATUS, watch: false });
  assert.equal(a.auto.status().decisions.length, 1);

  const b = await watching(t);
  await b.send(pop(W0));
  b.auto.setMode({ mode: "off" });
  b.clock.now = W0 + 2 * MIN;
  assert.equal(await b.send(back(b.clock.now, {}, { since_n: 2 })), undefined);
  assert.deepEqual(backLines(b.log), []);
});

test("back: after a restart the day's BKs and the POPs they follow come back from the log; a replayed BK is not decided again", async (t) => {
  const dir = tempDir(t, "back-restart");
  let current: AutoRig | undefined;
  const journalOf = (): FileJournal => new FileJournal(dir, () => current?.clock.now ?? W0, [TOKEN]);
  const withBack = (config: Config): void => void (config.auto.backWatch = true);
  current = await autoRig(t, { mode: "watch", journal: journalOf(), config: withBack });
  const a = current;
  await a.send(pop(W0));
  await a.send(pop(W0, { ticker: "WXYZ" }));
  a.clock.now = W0 + 2 * MIN;
  const first = back(a.clock.now, {}, { since_n: 2 });
  const orphan = back(a.clock.now, { ticker: "QQQQ" }, { since_n: 2 });
  assert.deepEqual(verdict(await a.send(first)), WOULD);
  assert.deepEqual(verdict(await a.send(orphan)), skipped("no_pop"));
  const before = a.auto.status();
  assert.deepEqual([before.decisions.length, before.back.would_place], [4, 1]);
  a.auto.close();

  // Started again ten seconds later, on the same log.
  current = await autoRig(t, { mode: "watch", journal: journalOf(), now: a.clock.now + 10 * SEC, config: withBack });
  const b = current;
  const after = b.auto.status();
  assert.deepEqual(after.decisions, before.decisions);
  assert.deepEqual([after.back.would_place, after.today.strong_pops], [1, 2]);

  // The feed replays the two BKs: neither is decided or written again.
  for (const setup of [first, orphan]) b.auto.onSetup({ ...setup });
  await b.auto.idle();
  assert.deepEqual(b.auto.status().decisions, before.decisions);
  assert.equal(b.log.readDay("2026-11-25").filter((line) => line["type"] === "auto_back").length, 2);

  // The BK channel still knows it took ABCD, and still knows WXYZ's POP of before the restart.
  b.clock.now += 20 * SEC;
  assert.deepEqual(verdict(await b.send(back(b.clock.now, { price: 2.42 }, { since_n: 3 }))), skipped("ticker_done"));
  const other = await b.send(back(b.clock.now, { ticker: "WXYZ" }, { since_n: 3 }));
  assert.deepEqual([verdict(other), other?.pop_price, other?.pop_at], [WOULD, 2.5, iso(W0)]);
  assert.equal(b.auto.status().back.would_place, 2);
});

test("back: a BK's bid and ask are read for the log like a POP's, and the candle saver hears of it", async (t) => {
  const heard: string[] = [];
  const a = await watching(
    t,
    { quoteWaitMs: 400, onDecided: (decision) => void heard.push(`${decision.ticker} ${decision.stage ?? "pop"} ${decision.action}`) },
    (config) => (config.auto.logQuotes = true),
  );
  await a.send(pop(W0));
  await until(() => a.world.streams().length === 1, "the POP's quote stream");
  a.world.tick(111, "bid", 2.49);
  a.world.tick(111, "ask", 2.51);
  await a.auto.quotesIdle();

  a.clock.now = W0 + 2 * MIN;
  const decision = await a.send(back(a.clock.now, {}, { since_n: 2 }));
  assert.deepEqual(verdict(decision), WOULD);
  await until(() => a.world.streams().length === 1, "the BK's quote stream");
  a.world.tick(111, "bid", 2.39);
  a.world.tick(111, "ask", 2.41);
  await a.auto.quotesIdle();
  const quotes = a.log.ofType("auto_quote");
  assert.deepEqual(
    quotes.map((line) => [line["alert_id"], line["price"], line["bid"], line["ask"]]),
    [
      [quotes[0]?.["alert_id"], 2.5, 2.49, 2.51],
      [decision?.alert_id, 2.4, 2.39, 2.41],
    ],
  );
  assert.deepEqual(a.world.streams(), []);
  assert.deepEqual(heard, ["ABCD pop would_place", "ABCD back would_place"]);
  assert.deepEqual(a.world.allPlaced(), []);
});
