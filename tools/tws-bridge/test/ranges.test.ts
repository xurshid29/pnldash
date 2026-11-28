import assert from "node:assert/strict";
import { test } from "node:test";
import type { AutoDecision } from "../src/auto.js";
import type { AutoWindow } from "../src/config.js";
import { FileJournal } from "../src/journal.js";
import type { JournalFields } from "../src/journal.js";
import { ExitWatch } from "../src/watch.js";
import { until } from "./fake-tws.js";
import type { FakeTws } from "./fake-tws.js";
import { buy, TOKEN } from "./harness.js";
import { autoRig, boughtAll, boughtPart, iso, knowMoreTickers, pop, soldAtTarget, taken, tempDir, TICKERS } from "./scenes.js";
import type { AutoRig } from "./scenes.js";

// The automation's ranges of the day (`auto.windows`): each with its own dollars a buy and its own
// budget of buys that may FILL in it (budgetUsd / amountUsd trades), at most `maxWaiting` buys
// waiting at once whatever has filled, and the waiting buys of a range cancelled once it has had
// its trades. An alert is bought only when its own time and the clock fall in the same range.
//
// Every buy here is an alert at 2.50: trigger 2.63, limit 2.66; $400 buys 150 shares, $600 225.

const SEC = 1000;

/** New York wall time on the winter test day (EST, UTC−5) or the summer one (EDT, UTC−4), as an instant. */
function ny(time: string, season: "winter" | "summer" = "winter"): number {
  const [h = 0, m = 0, s = 0] = time.split(":").map(Number);
  return season === "winter" ? Date.UTC(2026, 10, 25, h + 5, m, s) : Date.UTC(2026, 6, 15, h + 4, m, s);
}

/** Two ranges apart: the pre-market hour at $400 (5 trades), and the open's first hour at $600 (3 trades). */
function apart(): AutoWindow[] {
  return [
    { start: "04:00", end: "05:00", amountUsd: 400, budgetUsd: 2000 },
    { start: "09:30", end: "10:30", amountUsd: 600, budgetUsd: 1800 },
  ];
}

/** Two ranges that touch at 05:00. */
function touching(firstTrades = 5, secondTrades = 2): AutoWindow[] {
  return [
    { start: "04:00", end: "05:00", amountUsd: 400, budgetUsd: 400 * firstTrades },
    { start: "05:00", end: "06:00", amountUsd: 600, budgetUsd: 600 * secondTrades },
  ];
}

function verdict(decision: AutoDecision | undefined): [string, string] | undefined {
  return decision === undefined ? undefined : [decision.action, decision.reason];
}

async function placeOne(a: AutoRig, ticker: string, at = a.clock.now): Promise<number> {
  const decision = await a.send(pop(at, { ticker }));
  assert.deepEqual(verdict(decision), ["placed", "placed"], `${ticker}: ${decision?.text}`);
  const id = decision?.order_id ?? Number.NaN;
  taken(a, id);
  return id;
}

/** `[placed, trades, waiting]` of each range in the status. */
function counts(a: AutoRig): number[][] {
  return a.auto.status().windows.map((range) => [range.placed, range.trades, range.waiting]);
}

function statusOf(a: AutoRig, id: number): string | undefined {
  return a.bridge.allOrders().find((order) => order.order_id === id)?.status;
}

function cancels(a: AutoRig): unknown[] {
  return a.world.instances.flatMap((ib) => ib.callsOf("cancelOrder").map((call) => call.args[0]));
}

// ------------------------------------------------------------ two ranges in a day

test("ranges: two ranges in one day: each buy sized with its range's amount, and counted in its range", async (t) => {
  const a = await autoRig(t, { now: ny("04:30"), world: knowMoreTickers, config: (c) => (c.auto.windows = apart()) });
  const first = await a.send(pop(a.clock.now));
  assert.deepEqual([...(verdict(first) ?? []), first?.plan?.qty, first?.plan?.good_until], ["placed", "placed", 150, iso(ny("04:35"))]);
  boughtAll(a, first?.order_id ?? 0);

  a.clock.now = ny("09:45");
  const second = await a.send(pop(a.clock.now, { ticker: "WXYZ" }));
  assert.deepEqual([...(verdict(second) ?? []), second?.plan?.qty], ["placed", "placed", 225]);
  assert.match(second?.text ?? "", /: 225 shares \(\$600\)/);
  const record = a.bridge.orders().find((order) => order.order_id === second?.order_id);
  assert.deepEqual([record?.sizing, record?.sent.take_profit_qty], [{ mode: "usd", amount_usd: 600 }, 112]);

  const status = a.auto.status();
  assert.deepEqual(status.windows, [
    { start: "04:00", end: "05:00", start_at: iso(ny("04:00")), end_at: iso(ny("05:00")), open: false, amount_usd: 400, budget_usd: 2000, max_trades: 5, placed: 1, trades: 1, waiting: 0 },
    { start: "09:30", end: "10:30", start_at: iso(ny("09:30")), end_at: iso(ny("10:30")), open: true, amount_usd: 600, budget_usd: 1800, max_trades: 3, placed: 1, trades: 0, waiting: 1 },
  ]);
  assert.deepEqual([status.today.placed, status.today.trades, status.today.waiting], [2, 1, 1]);

  // One trade per ticker a day, across ranges: what the first range traded the second does not buy.
  assert.deepEqual(verdict(await a.send(pop(a.clock.now + SEC, { ticker: "ABCD" }))), ["skipped", "ticker_done"]);
  // Between the ranges nothing is bought; the words name both.
  a.clock.now = ny("07:00");
  const between = await a.send(pop(a.clock.now, { ticker: "QQQQ" }));
  assert.deepEqual(verdict(between), ["skipped", "outside_hours"]);
  assert.equal(between?.text, "outside its hours (04:00–05:00, 09:30–10:30 New York)");
});

test("ranges: the alert and the clock must be in the same range; the boundary second between two that touch", async (t) => {
  const decide = async (alertAt: number, now: number): Promise<AutoDecision | undefined> => {
    const a = await autoRig(t, { now, config: (c) => (c.auto.windows = touching()) });
    return a.send(pop(alertAt));
  };
  // The last full ten seconds of the first range: its $400, waiting until its end.
  const late = await decide(ny("04:59:50"), ny("04:59:50"));
  assert.deepEqual([...(verdict(late) ?? []), late?.plan?.qty, late?.plan?.good_until], ["placed", "placed", 150, iso(ny("05:00"))]);
  // An alert of the first range decided in the second: not bought.
  const across = await decide(ny("05:00") - 1, ny("05:00"));
  assert.deepEqual(verdict(across), ["skipped", "outside_hours"]);
  assert.equal(across?.text, "outside its hours (04:00–05:00, 05:00–06:00 New York)");
  // 05:00:00.000 itself is the second range's: its $600.
  const second = await decide(ny("05:00"), ny("05:00"));
  assert.deepEqual([...(verdict(second) ?? []), second?.plan?.qty, second?.plan?.good_until], ["placed", "placed", 225, iso(ny("05:05"))]);
  // One second before the first range's end: too late for a waiting buy in it.
  assert.deepEqual(verdict(await decide(ny("04:59:59"), ny("04:59:59"))), ["skipped", "window_closing"]);
});

test("ranges: the status names the open range, else the next of the day, else the last: before, inside, between, after, winter and summer", async (t) => {
  for (const season of ["winter", "summer"] as const) {
    const cases: Array<[string, string, boolean, boolean[], number, string | null, number]> = [
      // [time, range shown, it is open, each open, amount, blocked, slots free]
      ["03:00", "04:00", false, [false, false], 400, "outside_hours", 0],
      ["04:30", "04:00", true, [true, false], 400, null, 5],
      ["07:00", "09:30", false, [false, false], 600, "outside_hours", 0],
      ["09:45", "09:30", true, [false, true], 600, null, 5],
      ["11:00", "09:30", false, [false, false], 600, "outside_hours", 0],
    ];
    for (const [time, shown, open, each, amount, blocked, free] of cases) {
      const a = await autoRig(t, { now: ny(time, season), config: (c) => (c.auto.windows = apart()) });
      const status = a.auto.status();
      const end = shown === "04:00" ? "05:00" : "10:30";
      const what = `${season} ${time}`;
      assert.deepEqual(status.window, { start: shown, end, tz: "America/New_York", start_at: iso(ny(shown, season)), end_at: iso(ny(end, season)), open }, what);
      assert.deepEqual(status.windows.map((range) => range.open), each, what);
      assert.deepEqual(
        status.windows.map((range) => [range.start_at, range.end_at]),
        [
          [iso(ny("04:00", season)), iso(ny("05:00", season))],
          [iso(ny("09:30", season)), iso(ny("10:30", season))],
        ],
        what,
      );
      assert.deepEqual(
        [status.rule.amount_usd, status.rule.budget_usd, status.rule.max_trades, status.rule.slots, status.rule.max_waiting],
        amount === 400 ? [400, 2000, 5, 5, 5] : [600, 1800, 3, 3, 5],
        what,
      );
      assert.deepEqual([status.blocked, status.today.slots_free], [blocked, free], what);
      if (blocked === "outside_hours") assert.match(status.blocked_text ?? "", /\(04:00–05:00, 09:30–10:30 New York\)/);
    }
  }
  // Ranges written out of order: listed as written, "the next" and "the last" by the clock.
  const reversed = (): AutoWindow[] => apart().reverse();
  const early = await autoRig(t, { now: ny("03:00"), config: (c) => (c.auto.windows = reversed()) });
  assert.deepEqual([early.auto.status().windows.map((range) => range.start), early.auto.status().window.start], [["09:30", "04:00"], "04:00"]);
  const after = await autoRig(t, { now: ny("11:00"), config: (c) => (c.auto.windows = reversed()) });
  assert.equal(after.auto.status().window.start, "09:30");
});

test("ranges: a buy counts in the range it was placed in, whenever it fills; a full range does not stop the next", async (t) => {
  const a = await autoRig(t, { now: ny("04:58"), world: knowMoreTickers, config: (c) => (c.auto.windows = touching(1, 2)) });
  const early = await placeOne(a, "ABCD");
  a.clock.now = ny("05:01");
  boughtAll(a, early); // its fill reported in the second range
  assert.deepEqual(counts(a), [
    [1, 1, 0],
    [0, 0, 0],
  ]);
  // The first range had its one trade; the second is open and takes its own.
  assert.equal(a.auto.status().blocked, null);
  assert.deepEqual(verdict(await a.send(pop(a.clock.now, { ticker: "WXYZ" }))), ["placed", "placed"]);
  assert.deepEqual(counts(a)[1], [1, 0, 1]);
});

// ------------------------------------------------------ the waiting places

test("ranges: the waiting cap is the day's, apart from fills: maxWaiting 3, with fills and holds beside it", async (t) => {
  const a = await autoRig(t, { world: knowMoreTickers, config: (c) => (c.auto.maxWaiting = 3) });
  const ids: number[] = [];
  for (const ticker of TICKERS.slice(0, 3)) ids.push(await placeOne(a, ticker));
  assert.deepEqual(verdict(await a.send(pop(a.clock.now, { ticker: TICKERS[3] }))), ["skipped", "no_slot"]);
  assert.match(a.auto.status().decisions[0]?.text ?? "", /^3 buys are waiting already \(at most 3 at once\)$/);
  assert.equal(a.auto.status().blocked, "no_slot");
  // Each fill frees a place; what it holds takes none.
  boughtAll(a, ids[0] ?? 0);
  assert.deepEqual([a.auto.status().today.waiting, a.auto.status().today.held, a.auto.status().today.slots_free], [2, 1, 1]);
  assert.deepEqual(verdict(await a.send(pop(a.clock.now, { ticker: TICKERS[3] }))), ["placed", "placed"]);
  assert.deepEqual(verdict(await a.send(pop(a.clock.now, { ticker: TICKERS[4] }))), ["skipped", "no_slot"]);
});

// --------------------------------------------- a range that has had its trades

test("ranges: the fill that gives a range its trades cancels that range's buys still waiting, and nothing else", async (t) => {
  // The first range pays for 3 trades. Its buys were placed in its last minute and wait until 05:00:00;
  // TWS reports their fills a moment late, when the second range is open.
  const a = await autoRig(t, { now: ny("04:59"), world: knowMoreTickers, config: (c) => (c.auto.windows = touching(3, 2)) });
  const watch = new ExitWatch({ auto: a.config.auto, bridge: a.bridge, link: a.link, journal: a.journal, clock: () => a.clock.now, idleLookMs: 5 });
  t.after(() => watch.close());
  const [first, second, third, fourth] = [await placeOne(a, "ABCD"), await placeOne(a, "WXYZ"), await placeOne(a, "QQQQ"), await placeOne(a, "PENY")];
  const click = await a.bridge.order(buy({ ticker: "EEEE", entry: "stop" })); // the operator's, waiting
  taken(a, click.order_id);
  a.clock.now = ny("05:00:01");
  const later = await placeOne(a, "FFFF"); // the second range's, waiting
  assert.deepEqual(counts(a), [
    [4, 0, 4],
    [1, 0, 1],
  ]);

  boughtAll(a, first ?? 0);
  boughtPart(a, fourth ?? 0, 50); // a trade too, though its buy still works
  assert.deepEqual([cancels(a), a.journal.ofType("auto_range_full")], [[], []]);
  boughtAll(a, second ?? 0); // the third trade
  assert.deepEqual(cancels(a), [third]);
  const why = "the range 04:00–05:00 has its 3 trades";
  assert.deepEqual(a.journal.ofType("cancel").map((line) => [line["order_id"], line["why"]]), [[third, why]]);
  assert.deepEqual(a.journal.ofType("auto_range_full"), [{ type: "auto_range_full", start: "04:00", end: "05:00", trades: 3, max_trades: 3, cancelled: [third] }]);
  assert.deepEqual(
    [statusOf(a, third ?? 0), statusOf(a, fourth ?? 0), statusOf(a, later), statusOf(a, click.order_id)],
    ["PendingCancel", "Submitted", "PreSubmitted", "PreSubmitted"],
  );

  // The race: TWS had filled it before the cancel got there. It is a trade, and it is watched.
  boughtAll(a, third ?? 0);
  assert.deepEqual(counts(a)[0], [4, 4, 0]);
  assert.ok(watch.watching().includes(third ?? 0), JSON.stringify(watch.watching()));
  assert.equal(a.journal.ofType("auto_range_full").length, 1);
  assert.deepEqual(cancels(a), [third]);
});

test("ranges: the overshoot: with 4 trades and 5 waiting that all fill at once, a 5-trade range ends with 9, and no more", async (t) => {
  const a = await autoRig(t, { world: knowMoreTickers });
  for (const ticker of TICKERS.slice(0, 4)) {
    const id = await placeOne(a, ticker);
    boughtAll(a, id);
    soldAtTarget(a, id);
  }
  const waiting: number[] = [];
  for (const ticker of TICKERS.slice(4, 9)) waiting.push(await placeOne(a, ticker));
  assert.deepEqual(counts(a)[0], [9, 4, 5]);

  // TWS fills all five before the cancel the first of them causes can reach the others.
  for (const id of waiting) boughtAll(a, id);
  const [range] = a.auto.status().windows;
  assert.deepEqual([range?.trades, range?.max_trades, range?.waiting], [9, 5, 0]);
  assert.equal(9 - 5, a.config.auto.maxWaiting - 1);
  const full = a.journal.ofType("auto_range_full");
  assert.deepEqual([full.length, full[0]?.["trades"], full[0]?.["cancelled"]], [1, 5, waiting.slice(1)]);
  // And no more: the range is full, and nothing of it waits.
  assert.deepEqual(verdict(await a.send(pop(a.clock.now, { ticker: "ZZZZ" }))), ["skipped", "day_full"]);
  assert.deepEqual([a.auto.status().blocked, a.auto.status().today.trades], ["day_full", 9]);
});

test("ranges: a range full in the middle of a restart: the counts come back from the log, and a fill after the restart still cancels the rest", async (t) => {
  const dir = tempDir(t, "ranges-restart");
  let current: AutoRig | undefined;
  const journalOf = (): FileJournal => new FileJournal(dir, () => current?.clock.now ?? ny("04:30"), [TOKEN]);
  const three = (c: { auto: { windows: AutoWindow[] } }): void => void (c.auto.windows = [{ start: "04:00", end: "05:00", amountUsd: 400, budgetUsd: 1200 }]);
  const a = await autoRig(t, { now: ny("04:30"), journal: journalOf(), world: knowMoreTickers, config: three });
  current = a;
  const ids: number[] = [];
  for (const ticker of TICKERS.slice(0, 4)) ids.push(await placeOne(a, ticker));
  boughtAll(a, ids[0] ?? 0);
  boughtAll(a, ids[1] ?? 0);
  const before = counts(a);
  assert.deepEqual(before, [[4, 2, 2]]);
  a.auto.close();
  a.link.stop();

  // The bridge is started again; TWS still has the orders.
  const world = (w: FakeTws): void => {
    knowMoreTickers(w);
    for (let id = 1000; id < 1012; id += 1) w.orderIds.add(id);
  };
  const b = await autoRig(t, { now: ny("04:31"), journal: journalOf(), world, config: three });
  current = b;
  assert.deepEqual(counts(b), before);
  boughtAll(b, ids[2] ?? 0); // the third trade, reported on the new connection
  assert.deepEqual(b.world.current.callsOf("cancelOrder").map((call) => call.args[0]), [ids[3]]);
  const full = journalOf()
    .readDay("2026-11-25")
    .filter((line: JournalFields) => line["type"] === "auto_range_full");
  assert.deepEqual(full.map((line) => [line["trades"], line["cancelled"]]), [[3, [ids[3]]]]);
});

test("ranges: the order listener is removed at close; the exit watch's is still told first", async (t) => {
  const two = (c: { auto: { windows: AutoWindow[] } }): void => void (c.auto.windows = [{ start: "04:00", end: "05:00", amountUsd: 400, budgetUsd: 800 }]);
  const a = await autoRig(t, { world: knowMoreTickers, config: two });
  const told: string[] = [];
  a.bridge.onOrderChanged = (record) => told.push(`watch ${record.order_id}`);
  const remove = a.bridge.addOrderListener((record) => told.push(`listener ${record.order_id}`));
  const ids = [await placeOne(a, "ABCD"), await placeOne(a, "WXYZ"), await placeOne(a, "QQQQ")];
  told.length = 0;
  a.world.current.emit("orderStatus", ids[0], "Submitted", 0, 150, 0);
  assert.deepEqual(told, [`watch ${ids[0]}`, `listener ${ids[0]}`]);
  remove();
  told.length = 0;
  a.world.current.emit("orderStatus", ids[0], "PreSubmitted", 0, 150, 0);
  assert.deepEqual(told, [`watch ${ids[0]}`]);

  // The automation closed: its listener is gone, and the range's second trade cancels nothing.
  a.auto.close();
  boughtAll(a, ids[0] ?? 0);
  boughtAll(a, ids[1] ?? 0);
  assert.deepEqual([cancels(a), a.journal.ofType("auto_range_full")], [[], []]);
  assert.equal(statusOf(a, ids[2] ?? 0), "PreSubmitted");
  assert.ok(told.includes(`watch ${ids[1]}`));
});

test("ranges: cancelAutoWaiting sends nothing while TWS is not connected, and with `only` cancels only those", async (t) => {
  const a = await autoRig(t, { world: knowMoreTickers });
  const ids = [await placeOne(a, "ABCD"), await placeOne(a, "WXYZ"), await placeOne(a, "QQQQ")];
  assert.deepEqual(a.bridge.cancelAutoWaiting("a test", (record) => record.order_id === ids[1]), [ids[1]]);
  assert.deepEqual(cancels(a), [ids[1]]);
  a.world.mode = "refuse";
  a.world.drop();
  await until(() => !a.link.isReady(), "TWS gone");
  assert.deepEqual(a.bridge.cancelAutoWaiting("a test"), []);
  assert.deepEqual(cancels(a), [ids[1]]);
  assert.deepEqual([statusOf(a, ids[0] ?? 0), statusOf(a, ids[2] ?? 0)], ["PreSubmitted", "PreSubmitted"]);
});

// ------------------------------------------------------------------ watch only

test("ranges: watch only: its imagined buys wait in the range they were decided in; nothing fills, so no range is ever full", async (t) => {
  const a = await autoRig(t, { mode: "watch", now: ny("04:30"), world: knowMoreTickers, config: (c) => (c.auto.windows = apart()) });
  for (const ticker of TICKERS.slice(0, 5)) assert.deepEqual(verdict(await a.send(pop(a.clock.now, { ticker }))), ["would_place", "would_place"]);
  assert.deepEqual(counts(a), [
    [0, 0, 5],
    [0, 0, 0],
  ]);
  assert.deepEqual(verdict(await a.send(pop(a.clock.now, { ticker: TICKERS[5] }))), ["skipped", "no_slot"]);
  a.clock.now = ny("09:45");
  const second = await a.send(pop(a.clock.now, { ticker: TICKERS[5] }));
  assert.deepEqual([...(verdict(second) ?? []), second?.plan?.qty], ["would_place", "would_place", 225]);
  assert.deepEqual(counts(a).map((range) => range[2]), [0, 1]);
  assert.deepEqual([a.auto.status().today.placed, a.auto.status().today.trades, a.auto.status().blocked], [6, 0, "watch"]);
  assert.deepEqual(a.world.allPlaced(), []);
});
