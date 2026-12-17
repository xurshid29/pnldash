import assert from "node:assert/strict";
import { test } from "node:test";
import type { AutoDecision } from "../src/auto.js";
import type { AutoWindow } from "../src/config.js";
import { autoRig, boughtAll, iso, knowMoreTickers, pull, taken } from "./scenes.js";
import type { AutoRig } from "./scenes.js";

// Multiple NY trading windows (`auto.windows`) for Option A PULL automation.

const SEC = 1000;

function ny(time: string, season: "winter" | "summer" = "winter"): number {
  const [h = 0, m = 0, s = 0] = time.split(":").map(Number);
  return season === "winter" ? Date.UTC(2026, 10, 25, h + 5, m, s) : Date.UTC(2026, 6, 15, h + 4, m, s);
}

function apart(): AutoWindow[] {
  return [
    { start: "04:00", end: "05:00", amountUsd: 300, budgetUsd: 600 },
    { start: "09:30", end: "10:30", amountUsd: 600, budgetUsd: 1200 },
  ];
}

function touching(): AutoWindow[] {
  return [
    { start: "04:00", end: "05:00", amountUsd: 300, budgetUsd: 600 },
    { start: "05:00", end: "06:00", amountUsd: 600, budgetUsd: 1200 },
  ];
}

function verdict(d: AutoDecision | undefined): [string, string] | undefined {
  return d === undefined ? undefined : [d.action, d.reason];
}

function cancels(a: AutoRig): unknown[] {
  return a.world.instances.flatMap((ib) => ib.callsOf("cancelOrder").map((call) => call.args[0]));
}

test("ranges: each window sizes orders with its own amountUsd and counts its own fills", async (t) => {
  const a = await autoRig(t, {
    now: ny("04:30"),
    world: knowMoreTickers,
    config: (c) => {
      c.auto.windows = apart();
      c.auto.maxRedDeltaPct = 0;
    },
  });

  // Window 1 ($300 @ limit 2.51 = 119 shares)
  const first = await a.send(pull(a.clock.now, { ticker: "ABCD" }));
  assert.deepEqual(verdict(first), ["placed", "placed"]);
  assert.equal(first?.plan?.qty, 119);
  assert.equal(first?.plan?.good_until, iso(ny("04:40")));
  taken(a, first?.order_id ?? 0);
  boughtAll(a, first?.order_id ?? 0, 2.51);

  // Window 2 ($600 @ limit 2.51 = 239 shares)
  a.clock.now = ny("09:45");
  const second = await a.send(pull(a.clock.now, { ticker: "WXYZ" }));
  assert.deepEqual(verdict(second), ["placed", "placed"]);
  assert.equal(second?.plan?.qty, 239);

  const st = a.auto.status();
  assert.deepEqual(
    st.windows.map((w) => [w.start, w.end, w.open, w.placed, w.trades, w.waiting]),
    [
      ["04:00", "05:00", false, 1, 1, 0],
      ["09:30", "10:30", true, 1, 0, 1],
    ],
  );

  // Between ranges: skipped with outside_hours.
  a.clock.now = ny("07:00");
  const between = await a.send(pull(a.clock.now, { ticker: "QQQQ" }));
  assert.deepEqual(verdict(between), ["skipped", "outside_hours"]);
});

test("ranges: alert and clock must belong to the same range; boundary second between touching ranges", async (t) => {
  const decide = async (alertAt: number, now: number): Promise<AutoDecision | undefined> => {
    const a = await autoRig(t, {
      now,
      config: (c) => {
        c.auto.windows = touching();
        c.auto.maxRedDeltaPct = 0;
      },
    });
    return a.send(pull(alertAt));
  };

  // Last 10s of range 1 -> placed with good_until capped at 05:00.
  const late = await decide(ny("04:59:50"), ny("04:59:50"));
  assert.deepEqual(verdict(late), ["placed", "placed"]);
  assert.equal(late?.plan?.qty, 119);
  assert.equal(late?.plan?.good_until, iso(ny("05:00")));

  // Alert from range 1 arriving in range 2 -> outside_hours.
  assert.deepEqual(verdict(await decide(ny("05:00") - 1, ny("05:00"))), ["skipped", "outside_hours"]);

  // 05:00:00 itself -> range 2 ($600 -> 239 shares).
  const second = await decide(ny("05:00"), ny("05:00"));
  assert.deepEqual(verdict(second), ["placed", "placed"]);
  assert.equal(second?.plan?.qty, 239);

  // 1s before range end -> window_closing.
  assert.deepEqual(verdict(await decide(ny("04:59:59"), ny("04:59:59"))), ["skipped", "window_closing"]);
});

test("ranges: once a range fills its max trades, remaining waiting buys in that range are cancelled", async (t) => {
  const a = await autoRig(t, {
    now: ny("04:30"),
    world: knowMoreTickers,
    config: (c) => {
      c.auto.windows = [{ start: "04:00", end: "05:00", amountUsd: 300, budgetUsd: 600 }]; // 2 trades max
      c.auto.maxWaiting = 3;
      c.auto.maxRedDeltaPct = 0;
    },
  });
  const d1 = await a.send(pull(a.clock.now, { ticker: "ABCD" }));
  const d2 = await a.send(pull(a.clock.now + SEC, { ticker: "WXYZ" }));
  const d3 = await a.send(pull(a.clock.now + 2 * SEC, { ticker: "QQQQ" }));
  const [id1, id2, id3] = [d1!.order_id!, d2!.order_id!, d3!.order_id!];
  taken(a, id1);
  taken(a, id2);
  taken(a, id3);

  boughtAll(a, id1, 2.51);
  assert.deepEqual(cancels(a), []);
  boughtAll(a, id2, 2.51);
  // 2 of 2 filled -> resting order 3 is cancelled and logged as auto_range_full!
  assert.deepEqual(cancels(a), [id3]);
  assert.equal(a.journal.ofType("auto_range_full").length, 1);
  assert.equal(a.auto.status().blocked, "day_full");
  assert.deepEqual(verdict(await a.send(pull(a.clock.now + 5 * SEC, { ticker: "EEEE" }))), ["skipped", "day_full"]);
});

test("ranges: winter and summer NY DST offsets map status.window accurately", async (t) => {
  for (const season of ["winter", "summer"] as const) {
    const a = await autoRig(t, {
      now: ny("09:45", season),
      config: (c) => {
        c.auto.windows = apart();
      },
    });
    const st = a.auto.status();
    assert.deepEqual(
      [st.window.start, st.window.end, st.window.open, st.window.start_at, st.window.end_at],
      ["09:30", "10:30", true, iso(ny("09:30", season)), iso(ny("10:30", season))],
      season,
    );
  }
});
