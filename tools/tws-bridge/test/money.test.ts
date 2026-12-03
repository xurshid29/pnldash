import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { AutoDecision } from "../src/auto.js";
import { settledCashOf } from "../src/bridge.js";
import type { Config } from "../src/config.js";
import type { FeedSetup } from "../src/feed.js";
import type { FakeTws } from "./fake-tws.js";
import { autoRig, boughtAll, both, iso, knowMoreTickers, pop, soldAtTarget, taken, W0 } from "./scenes.js";
import type { AutoRig } from "./scenes.js";

// The money of a cash account (2026-12-03). The operator, ahead of a first real account of $1,500: "keep POP and BK
// separately, with one big range and 1500 daily total", then, after research/ema-vwap/live_start_study.py, "Let's build it,
// keep running paper but with this new limits, so it simulates the live account".
//
// `auto.cashUsd`: what the automation may spend in a New York day, both channels together, counted by what FILLED (a buy
// still waiting counts for nothing: the study found counting them lost most of the profit), a sale giving nothing back the
// same day, a position from an earlier day counting all day. `auto.checkCash`: TWS's settled cash read before each buy.
//
// Every POP here is ABCD (or another ticker) at 2.50: trigger 2.63, limit 2.66, $400 buys 150 shares; bought at 2.64 = $396.

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

function verdict(decision: AutoDecision | undefined): [string, string] | undefined {
  return decision === undefined ? undefined : [decision.action, decision.reason];
}

function cancels(a: AutoRig): unknown[] {
  return a.world.instances.flatMap((ib) => ib.callsOf("cancelOrder").map((call) => call.args[0]));
}

function summaryCalls(a: AutoRig, name: string): unknown[][] {
  return a.world.instances.flatMap((ib) => ib.callsOf(name).map((call) => call.args));
}

async function placed(a: AutoRig, ticker: string): Promise<number> {
  const decision = await a.send(pop(a.clock.now, { ticker }));
  assert.deepEqual(verdict(decision), ["placed", "placed"], `${ticker}: ${decision?.text}`);
  const id = decision?.order_id ?? Number.NaN;
  taken(a, id);
  return id;
}

function cashRig(t: TestContext, cashUsd: number, options: { mode?: "on" | "watch"; check?: boolean; world?: (w: FakeTws) => void; set?: (c: Config) => void } = {}) {
  return autoRig(t, {
    mode: options.mode ?? "on",
    world: both(knowMoreTickers, options.world ?? (() => undefined)),
    config: (config) => {
      config.auto.cashUsd = cashUsd;
      config.auto.checkCash = options.check ?? false;
      options.set?.(config);
    },
  });
}

test("money: buys still waiting count for nothing; the fills do, and once no buy fits the waiting ones are cancelled and the next is skipped", async (t) => {
  const a = await cashRig(t, 1000);
  const [first, second, third] = [await placed(a, "ABCD"), await placed(a, "WXYZ"), await placed(a, "QQQQ")];
  // three buys of $400 wait at once in $1,000: none has filled, nothing is spent
  assert.deepEqual(a.auto.status().money, { cash_usd: 1000, spent_usd: 0, held_usd: 0, free_usd: 1000, check_cash: false, settled_cash: null });

  boughtAll(a, first, 2.64);
  a.clock.now += 1000;
  assert.deepEqual([a.auto.status().money.spent_usd, a.auto.status().money.free_usd, cancels(a)], [396, 604, []]);
  boughtAll(a, second, 2.64);
  // $792 spent, $208 left: a $400 buy no longer fits, so the one still waiting is cancelled
  assert.deepEqual(cancels(a), [third]);
  assert.deepEqual(a.journal.ofType("cancel").map((line) => line["why"]), ["the day's money is spent ($792 of $1000)"]);
  assert.deepEqual(
    a.journal.ofType("auto_cash_full").map(({ type: _type, ...fields }) => fields),
    [{ cash_usd: 1000, spent_usd: 792, held_usd: 0, cancelled: [third] }],
  );
  const next = await a.send(pop(a.clock.now, { ticker: "PENY" }));
  assert.deepEqual([verdict(next), next?.text], [["skipped", "no_cash"], "$792 of the day's $1000 is spent: a $400 buy does not fit"]);
  const status = a.auto.status();
  assert.deepEqual([status.blocked, status.blocked_text], ["no_cash", "$792 of the day's $1000 is spent: a $400 buy does not fit. It buys nothing more today."]);

  // A sale gives nothing back the same day.
  soldAtTarget(a, first, 3.2);
  assert.deepEqual([a.auto.status().money.spent_usd, a.auto.status().money.free_usd], [792, 208]);
});

test("money: with no limit (cashUsd 0, the default) nothing is counted against anything", async (t) => {
  const a = await cashRig(t, 0);
  const [first, second] = [await placed(a, "ABCD"), await placed(a, "WXYZ")];
  boughtAll(a, first, 2.64);
  boughtAll(a, second, 2.64);
  assert.deepEqual(a.auto.status().money, { cash_usd: 0, spent_usd: 792, held_usd: 0, free_usd: null, check_cash: false, settled_cash: null });
  assert.deepEqual(verdict(await a.send(pop(a.clock.now, { ticker: "QQQQ" }))), ["placed", "placed"]);
  assert.equal(a.auto.status().blocked, null);
});

test("money: Watch only fills nothing, so it spends nothing: every POP it would buy, whatever the limit", async (t) => {
  const a = await cashRig(t, 400, { mode: "watch" });
  for (const ticker of ["ABCD", "WXYZ", "QQQQ"]) assert.deepEqual(verdict(await a.send(pop(a.clock.now, { ticker }))), ["would_place", "would_place"]);
  assert.deepEqual([a.auto.status().money.spent_usd, a.auto.status().money.free_usd], [0, 400]);
});

test("money: a position from an earlier day counts at cost all day, sold or not; the day after it is gone", async (t) => {
  const a = await cashRig(t, 1000);
  const kept = await placed(a, "ABCD");
  boughtAll(a, kept, 2.64);
  assert.deepEqual([a.auto.status().money.spent_usd, a.auto.status().money.held_usd], [396, 0]);

  a.clock.now = W0 + DAY; // 04:30 New York the next day: yesterday's buy is no longer today's, its shares are still held
  assert.deepEqual(a.auto.status().money, { cash_usd: 1000, spent_usd: 0, held_usd: 396, free_usd: 604, check_cash: false, settled_cash: null });
  // $604 left fits one $400 buy, and once that has filled the second does not fit
  const today = await placed(a, "WXYZ");
  boughtAll(a, today, 2.64);
  const next = await a.send(pop(a.clock.now, { ticker: "QQQQ" }));
  assert.deepEqual(
    [verdict(next), next?.text],
    [["skipped", "no_cash"], "$792 of the day's $1000 is spent (today's buys $396, positions from an earlier day $396): a $400 buy does not fit"],
  );
  // sold today: its money settles tomorrow, so it still counts today
  soldAtTarget(a, kept, 3.2);
  assert.deepEqual([a.auto.status().money.held_usd, a.auto.status().money.free_usd], [396, 208]);

  a.clock.now = W0 + 2 * DAY;
  assert.deepEqual([a.auto.status().money.spent_usd, a.auto.status().money.held_usd, a.auto.status().money.free_usd], [0, 396, 604]);
  soldAtTarget(a, today, 3.2); // sold on the day after its buy: it counts until that day ends
  a.clock.now = W0 + 3 * DAY;
  assert.deepEqual([a.auto.status().money.held_usd, a.auto.status().money.free_usd], [0, 1000]);
});

// ------------------------------------------------------------ the BK channel shares it

let backs = 0;

/** A gray POP of the 3-minute alert, its candle green. */
function gray3(at: number, overrides: Partial<FeedSetup> = {}): FeedSetup {
  const base = pop(at, overrides);
  return { ...base, setup: { ...base.setup, candle_tf: "3", body_pct: 3.2, weak: true } };
}

/** A BACK of the 3-minute alert sent at its candle's close: ABCD closed 2.45, touched 2.40, three candles after its POP. */
function back3(at: number): FeedSetup {
  backs += 1;
  return {
    id: `money-bk-${backs}`,
    ticker: "ABCD",
    at: iso(at),
    stage: "back",
    price: 2.45,
    mode: "quiet",
    why: "weak",
    setup: { weak: true, candle_tf: "3", vol_x: 2.6, ran_pct: 14.5, bb_w: 23.4, bb_over: 4.1, body_pct: 3.2, since_n: 3, touched: 2.4, at_close: true },
  };
}

const BK_AS_SET = (config: Config): void => {
  config.auto.backWatch = true;
  config.auto.backBuy = true;
  config.auto.backNeedGreenPop = true;
  config.auto.backMaxBandWidthPct = 0;
  config.auto.backAnyPop = true;
  config.auto.backNeedClose = true;
  config.auto.backExit = "pop";
  config.auto.backPerTicker = 5;
};

test("money: the BK channel spends from the same money: a POP's fill leaves too little for a BK, which is skipped", async (t) => {
  const a = await cashRig(t, 700, { set: BK_AS_SET });
  const popBuy = await placed(a, "WXYZ");
  boughtAll(a, popBuy, 2.64);
  assert.equal(await a.send(gray3(a.clock.now)), undefined);
  a.clock.now += 9 * MIN;
  a.world.asks.set("ABCD", 2.47);
  const bk = await a.send(back3(a.clock.now));
  assert.deepEqual([verdict(bk), bk?.text], [["skipped", "no_cash"], "BK: $396 of the day's $700 is spent: a $400 buy does not fit"]);

  // With room for it, the BK is bought, and its fill counts for the POPs.
  const b = await cashRig(t, 1200, { set: BK_AS_SET });
  assert.equal(await b.send(gray3(b.clock.now)), undefined);
  b.clock.now += 9 * MIN;
  b.world.asks.set("ABCD", 2.47);
  const bought = await b.send(back3(b.clock.now));
  assert.deepEqual(verdict(bought), ["placed", "placed"], bought?.text);
  boughtAll(b, bought?.order_id ?? 0, 2.46);
  // 162 shares at 2.46
  assert.deepEqual([b.auto.status().money.spent_usd, b.auto.status().money.free_usd], [398.52, 801.48]);
});

// ------------------------------------------------------------ the settled cash from TWS

test("cash check: On, the settled cash is read from TWS before the buy; a buy it does not cover is skipped; the reading is logged and shown", async (t) => {
  const a = await cashRig(t, 0, { check: true, world: (w) => w.accountValues.set("SettledCash", "350.00") });
  const short = await a.send(pop(a.clock.now));
  assert.deepEqual([verdict(short), short?.text], [["skipped", "no_cash"], "the account's settled cash is $350: a $400 buy does not fit"]);
  const asked = summaryCalls(a, "reqAccountSummary");
  assert.deepEqual(asked.map((args) => args.slice(1)), [["All", "SettledCash"]]);
  // one reading: the subscription is ended with its answer
  assert.deepEqual(summaryCalls(a, "cancelAccountSummary"), [[asked[0]?.[0]]]);
  assert.deepEqual(a.journal.ofType("tws_cash").map(({ type: _type, ...fields }) => fields), [{ usd: 350, error: null }]);
  assert.deepEqual(a.auto.status().money.settled_cash, { usd: 350, error: null, at: iso(W0) });
  assert.equal(a.world.allPlaced().length, 0);

  a.world.accountValues.set("SettledCash", "5000.50");
  assert.deepEqual(verdict(await a.send(pop(a.clock.now, { ticker: "WXYZ" }))), ["placed", "placed"]);
  assert.equal(a.auto.status().money.settled_cash?.usd, 5000.5);
});

test("cash check: while TWS does not say, no buy goes out; Watch only never asks", async (t) => {
  const a = await cashRig(t, 0, { check: true, world: (w) => (w.silentSummary = true) });
  const blind = await a.send(pop(a.clock.now));
  assert.deepEqual([verdict(blind), blind?.text], [["skipped", "no_cash"], "the account's settled cash is not known (TWS did not report it within 40 ms)"]);
  assert.deepEqual(a.journal.ofType("tws_cash").map(({ type: _type, ...fields }) => fields), [{ usd: null, error: "TWS did not report it within 40 ms" }]);

  const w = await cashRig(t, 0, { mode: "watch", check: true, world: (world) => world.accountValues.set("SettledCash", "10") });
  assert.deepEqual(verdict(await w.send(pop(w.clock.now))), ["would_place", "would_place"]);
  assert.deepEqual(summaryCalls(w, "reqAccountSummary"), []);
});

test("cash check: the smallest of the login's accounts, in US dollars only; a missing or unreadable line is no reading", () => {
  const row = (account: string, value: string, currency = "USD", tag = "SettledCash") => ({ account, tag, value, currency });
  assert.deepEqual(settledCashOf([row("DU111", "1500"), row("DU222", "820.456")], ["DU111", "DU222"]), { usd: 820.46, error: null });
  assert.deepEqual(settledCashOf([row("DU111", "1500"), row("DU111", "9", "USD", "TotalCashValue")], ["DU111"]), { usd: 1500, error: null });
  assert.deepEqual(settledCashOf([row("DU111", "1500", "EUR")], ["DU111"]), { usd: null, error: "TWS gave no settled cash in US dollars for DU…11" });
  assert.deepEqual(settledCashOf([row("DU111", "")], ["DU111"]), { usd: null, error: "the settled cash of DU…11 could not be read" });
  assert.deepEqual(settledCashOf([row("DU111", "1500")], []), { usd: null, error: "TWS named no account" });
});
