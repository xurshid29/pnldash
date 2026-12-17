import assert from "node:assert/strict";
import { test } from "node:test";
import { autoPullOrderConfig } from "../src/bridge.js";
import type { AutoPullBuy } from "../src/bridge.js";
import { AUTO_DEFAULTS, defaultConfig } from "../src/config.js";
import { listing } from "./fake-tws.js";
import { buy, refuses, rig, TOKEN } from "./harness.js";
import type { Rig } from "./harness.js";
import { boughtAll, iso, taken, W0 } from "./scenes.js";

// The Option A PULL automation's bridge layer: `autoPullOrderConfig`, `autoPullPlan`,
// `autoPullOrder`, `autoBlocker`, and `cancelAutoWaiting`.

const SEC = 1000;
const CLOSE = Date.parse("2026-11-25T21:00:00Z"); // 16:00 New York (EST)

let alerts = 0;

function autoBuy(r: Rig, overrides: Partial<AutoPullBuy> = {}): AutoPullBuy {
  alerts += 1;
  return {
    ticker: "ABCD",
    alertPrice: 2.55,
    limitPrice: 2.5,
    alertAt: iso(r.clock.now),
    alertId: `pull-${alerts}`,
    validSec: 600,
    amountUsd: 300,
    notAfterMs: CLOSE,
    ...overrides,
  };
}

test("autoPullOrderConfig: applies Option A PULL settings over click defaults", () => {
  const base = defaultConfig(TOKEN);
  base.order.outsideRth = false;
  base.order.useAlertStop = true;
  base.order.amountUsd = 0;
  base.order.takeProfitPct = 10;
  base.order.stopPct = 5;
  const cfg = autoPullOrderConfig(base.order, AUTO_DEFAULTS, 600, 300);
  assert.deepEqual(
    {
      amountUsd: cfg.amountUsd,
      entryLimitOffsetPct: cfg.entryLimitOffsetPct,
      entryLimitValidSec: cfg.entryLimitValidSec,
      entryLimitMaxBelowPct: cfg.entryLimitMaxBelowPct,
      takeProfitPct: cfg.takeProfitPct,
      stopPct: cfg.stopPct,
      stopLimitOffsetPct: cfg.stopLimitOffsetPct,
      useAlertStop: cfg.useAlertStop,
      takeProfitPortion: cfg.takeProfitPortion,
      outsideRth: cfg.outsideRth,
    },
    {
      amountUsd: 300,
      entryLimitOffsetPct: 0.5,
      entryLimitValidSec: 600,
      entryLimitMaxBelowPct: 3.0,
      takeProfitPct: 12.0,
      stopPct: 6.0,
      stopLimitOffsetPct: 3.0,
      useAlertStop: false,
      takeProfitPortion: 1,
      outsideRth: true,
    },
  );
});

test("autoPullOrder: places resting GTD limit buy @ 20 EMA + 0.5% with full +12% TP and -6%/-3% stop", async (t) => {
  const r = await rig(t, { now: W0 });
  const record = await r.bridge.autoPullOrder(autoBuy(r));

  // EMA 2.50 + 0.5% = 2.5125 -> 2.51; $300 / 2.51 = 119 shares; TP = 2.51 * 1.12 = 2.81; stop = floor(2.51 * 0.94) = 2.35; stop_limit = floor(2.35 * 0.97) = 2.27
  assert.equal(record.source, "auto");
  assert.equal(record.entry, "limit");
  assert.equal(record.asked.stage, "pull");
  assert.equal(record.asked.limit_price, 2.5);
  assert.deepEqual(record.sizing, { mode: "usd", amount_usd: 300 });
  assert.deepEqual(
    {
      qty: record.sent.qty,
      limit: record.sent.limit,
      trigger: record.sent.trigger,
      take_profit: record.sent.take_profit,
      take_profit_qty: record.sent.take_profit_qty,
      stop: record.sent.stop,
      stop_limit: record.sent.stop_limit,
      outside_rth: record.sent.outside_rth,
      good_until: record.sent.good_until,
    },
    {
      qty: 119,
      limit: 2.51,
      trigger: null,
      take_profit: 2.81,
      take_profit_qty: 119,
      stop: 2.35,
      stop_limit: 2.27,
      outside_rth: true,
      good_until: iso(W0 + 600 * SEC),
    },
  );

  // Exact IB legs: BUY LMT GTD, SELL LMT GTC (full qty), SELL STP LMT GTC (full qty).
  const placed = r.world.allPlaced();
  assert.equal(placed.length, 3);
  assert.equal(placed[0]?.order.orderType, "LMT");
  assert.equal(placed[0]?.order.tif, "GTD");
  assert.equal(placed[0]?.order.lmtPrice, 2.51);
  assert.equal(placed[1]?.order.orderType, "LMT");
  assert.equal(placed[1]?.order.totalQuantity, 119);
  assert.equal(placed[1]?.order.lmtPrice, 2.81);
  assert.equal(placed[2]?.order.orderType, "STP LMT");
  assert.equal(placed[2]?.order.auxPrice, 2.35);
  assert.equal(placed[2]?.order.lmtPrice, 2.27);
});

test("autoPullPlan: computes plan offline, enforces maxShares / maxNotionalUsd, and caps goodUntil at notAfterMs", async (t) => {
  const r = await rig(t, {
    now: W0,
    config: (c) => {
      c.limits.maxShares = 200;
      c.limits.maxNotionalUsd = 400;
    },
  });
  const { plan, goodUntilMs } = r.bridge.autoPullPlan(autoBuy(r, { notAfterMs: W0 + 90_500 }));
  assert.equal(plan.entry, "limit");
  assert.equal(plan.limit, 2.51);
  assert.equal(plan.qty, 119);
  assert.equal(plan.takeProfit, 2.81);
  assert.equal(plan.stop, 2.35);
  assert.equal(goodUntilMs, W0 + 90 * SEC);

  // Exceeding maxShares ($300 at $1.01 = 297 > 200) is refused.
  assert.throws(
    () => r.bridge.autoPullPlan(autoBuy(r, { limitPrice: 1.0, alertPrice: 1.02 })),
    /too_many_shares|above maxShares/,
  );
  // Exceeding maxNotionalUsd ($500 > $400) is refused.
  assert.throws(
    () => r.bridge.autoPullPlan(autoBuy(r, { amountUsd: 500 })),
    /above maxNotionalUsd/,
  );
});

test("autoPullOrder: enforces below_level anti-knife guard when live ask is already > 3% below buy limit", async (t) => {
  const r = await rig(t, { now: W0 });
  // EMA 2.50 -> limit 2.51; live ask 2.40 is 4.4% below limit (> 3% max) -> refused!
  r.world.asks.set("ABCD", 2.4);
  await refuses(r.bridge.autoPullOrder(autoBuy(r)), 422, "below_level");
  assert.equal(r.world.allPlaced().length, 0);

  // Live ask 2.48 is only 1.2% below limit -> allowed!
  r.world.asks.set("ABCD", 2.48);
  const ok = await r.bridge.autoPullOrder(autoBuy(r));
  assert.equal(ok.sent.limit, 2.51);
});

test("autoPullOrder: auto.paperOnly blocks live accounts even when top-level paperOnly is off", async (t) => {
  const r = await rig(t, {
    now: W0,
    world: (w) => {
      w.accounts = "U1234567";
    },
    config: (c) => {
      c.paperOnly = false;
      c.auto.paperOnly = true;
    },
  });
  assert.equal(r.bridge.autoBlocker()?.code, "not_paper");
  await refuses(r.bridge.autoPullOrder(autoBuy(r)), 409, "not_paper");
  // Clicks are still allowed when paperOnly is off.
  const click = await r.bridge.order(buy());
  assert.equal(click.ticker, "ABCD");
});

test("autoPullOrder: counts daily orders separately from clicks and cancels only waiting auto buys", async (t) => {
  const r = await rig(t, {
    now: W0,
    world: (w) => {
      w.contracts.set("WXYZ", [listing("WXYZ", 222, "NASDAQ")]);
      w.contracts.set("QQQQ", [listing("QQQQ", 333, "NASDAQ")]);
    },
    config: (c) => {
      c.limits.maxOrdersPerDay = 1;
      c.auto.maxOrdersPerDay = 2;
    },
  });

  // One click uses up click limit, not auto limit.
  const click = await r.bridge.order(buy({ ticker: "QQQQ" }));
  taken(r, click.order_id);
  await refuses(r.bridge.order(buy({ ticker: "ABCD" })), 409, "daily_limit");

  // Auto places two orders: first fills, second waits.
  const a1 = await r.bridge.autoPullOrder(autoBuy(r, { ticker: "ABCD" }));
  taken(r, a1.order_id);
  boughtAll(r, a1.order_id, 2.51);
  const a2 = await r.bridge.autoPullOrder(autoBuy(r, { ticker: "WXYZ" }));
  taken(r, a2.order_id);
  await refuses(r.bridge.autoPullOrder(autoBuy(r, { ticker: "ABCD" })), 409, "daily_limit");

  // cancelAutoWaiting cancels ONLY the waiting auto buy (a2), never the filled one (a1) or the click (click).
  const cancelled = r.bridge.cancelAutoWaiting("test_cancel");
  assert.deepEqual(cancelled, [a2.order_id]);
});

test("autoPullOrder: refuses window_closing when less than 5 seconds remain in window", async (t) => {
  const r = await rig(t, { now: W0 });
  await refuses(r.bridge.autoPullOrder(autoBuy(r, { notAfterMs: W0 + 3000 })), 409, "window_closing");
});
