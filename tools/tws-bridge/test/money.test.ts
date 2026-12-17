import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { AutoDecision } from "../src/auto.js";
import { settledCashOf } from "../src/bridge.js";
import type { Config } from "../src/config.js";
import type { FakeTws } from "./fake-tws.js";
import { autoRig, boughtAll, both, knowMoreTickers, pull, soldAtTarget, taken, W0 } from "./scenes.js";
import type { AutoRig } from "./scenes.js";

// Cash-account daily spend limit (`auto.cashUsd`) and TWS SettledCash guard (`auto.checkCash`)
// for Option A PULL automation. Each buy here is $500 @ limit 2.51 -> 199 shares; filled @ 2.51 = $499.49.

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

function verdict(d: AutoDecision | undefined): [string, string] | undefined {
  return d === undefined ? undefined : [d.action, d.reason];
}

function cancels(a: AutoRig): unknown[] {
  return a.world.instances.flatMap((ib) => ib.callsOf("cancelOrder").map((call) => call.args[0]));
}

async function placed(a: AutoRig, ticker: string): Promise<number> {
  const decision = await a.send(pull(a.clock.now, { ticker }));
  assert.deepEqual(verdict(decision), ["placed", "placed"], `${ticker}: ${decision?.text}`);
  const id = decision?.order_id ?? Number.NaN;
  taken(a, id);
  return id;
}

function cashRig(
  t: TestContext,
  cashUsd: number,
  options: { mode?: "on" | "watch"; check?: boolean; world?: (w: FakeTws) => void; set?: (c: Config) => void } = {},
) {
  return autoRig(t, {
    mode: options.mode ?? "on",
    world: both(knowMoreTickers, options.world ?? (() => undefined)),
    config: (config) => {
      config.auto.cashUsd = cashUsd;
      config.auto.checkCash = options.check ?? false;
      config.auto.maxWaiting = 5;
      config.auto.maxRedDeltaPct = 0;
      options.set?.(config);
    },
  });
}

test("money: waiting buys count for nothing; fills spend cashUsd and cancel remaining waiting buys once no buy fits", async (t) => {
  const a = await cashRig(t, 1200);
  const [first, second, third] = [await placed(a, "ABCD"), await placed(a, "WXYZ"), await placed(a, "QQQQ")];
  assert.deepEqual(a.auto.status().money, { cash_usd: 1200, spent_usd: 0, held_usd: 0, free_usd: 1200, check_cash: false, settled_cash: null });

  boughtAll(a, first, 2.51); // 199 * 2.51 = 499.49
  a.clock.now += 1000;
  assert.deepEqual([a.auto.status().money.spent_usd, a.auto.status().money.free_usd, cancels(a)], [499.49, 700.51, []]);

  boughtAll(a, second, 2.51); // 998.98 spent, 201.02 left (< $500 buy) -> third cancelled!
  assert.deepEqual(cancels(a), [third]);
  assert.equal(a.journal.ofType("auto_cash_full").length, 1);
  assert.deepEqual(verdict(await a.send(pull(a.clock.now, { ticker: "EEEE" }))), ["skipped", "no_cash"]);
  assert.equal(a.auto.status().blocked, "no_cash");

  // Same-day sale does not restore cash until T+1.
  soldAtTarget(a, first, 2.81);
  assert.deepEqual([a.auto.status().money.spent_usd, a.auto.status().money.free_usd], [998.98, 201.02]);
});

test("money: carried position from prior day counts at cost all day until the day after exit", async (t) => {
  const a = await cashRig(t, 1200);
  const kept = await placed(a, "ABCD");
  boughtAll(a, kept, 2.51);

  a.clock.now = W0 + DAY;
  assert.deepEqual([a.auto.status().money.spent_usd, a.auto.status().money.held_usd, a.auto.status().money.free_usd], [0, 499.49, 700.51]);

  const today = await placed(a, "WXYZ");
  boughtAll(a, today, 2.51);
  assert.deepEqual(verdict(await a.send(pull(a.clock.now, { ticker: "QQQQ" }))), ["skipped", "no_cash"]);

  soldAtTarget(a, kept, 2.81);
  assert.equal(a.auto.status().money.held_usd, 499.49);
  soldAtTarget(a, today, 2.81);

  a.clock.now = W0 + 2 * DAY;
  assert.deepEqual([a.auto.status().money.held_usd, a.auto.status().money.free_usd], [0, 1200]);
});

test("money: checkCash reads TWS SettledCash before placing in On mode and blocks if insufficient or unavailable", async (t) => {
  const a = await cashRig(t, 0, {
    check: true,
    world: (w) => {
      w.accountValues.set("SettledCash", "250.00");
    },
  });
  const low = await a.send(pull(W0, { ticker: "ABCD" }));
  assert.deepEqual(verdict(low), ["skipped", "no_cash"]);
  assert.equal(a.auto.status().money.settled_cash?.usd, 250);

  a.world.accountValues.set("SettledCash", "1200.00");
  const ok = await a.send(pull(W0 + 1000, { ticker: "WXYZ" }));
  assert.deepEqual(verdict(ok), ["placed", "placed"]);
  assert.equal(a.auto.status().money.settled_cash?.usd, 1200);
});

test("settledCashOf: picks minimum USD SettledCash across accounts", () => {
  assert.deepEqual(
    settledCashOf(
      [
        { account: "DU111", tag: "SettledCash", value: "1500.5", currency: "USD" },
        { account: "DU222", tag: "SettledCash", value: "900.25", currency: "USD" },
      ],
      ["DU111", "DU222"],
    ),
    { usd: 900.25, error: null },
  );
  assert.equal(settledCashOf([], ["DU111"]).usd, null);
});
