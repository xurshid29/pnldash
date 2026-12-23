import assert from "node:assert/strict";
import { test } from "node:test";
import { until } from "./fake-tws.js";
import { refuses, rig } from "./harness.js";

test("quick controls: instant buy applies custom amount_usd, limit_offset_pct, take_profit_pct (incl 0 = off) and stop_pct", async (t) => {
  const r = await rig(t, {
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.quickLimitOffsetPct = 1;
      c.order.takeProfitPct = 15;
      c.order.stopPct = 10;
      c.limits.maxNotionalUsd = 1000;
      c.limits.maxShares = 5000;
    },
    world: (w) => {
      w.bids.set("ABCD", 2.48);
      w.asks.set("ABCD", 2.5);
      w.asks.set("WXYZ", 2.5);
    },
  });

  // Custom $250, ask +2% (= 2.55), no TP (0), SL -8%
  const order = await r.bridge.order({
    ticker: "ABCD",
    quick: true,
    stage: "manual",
    amount_usd: 250,
    limit_offset_pct: 2,
    take_profit_pct: 0,
    stop_pct: 8,
    max_spread_pct: 2,
  });
  assert.equal(order.limit, 2.55);
  assert.equal(order.qty, Math.floor(250 / 2.55));
  assert.equal(order.take_profit, null);
  assert.ok(order.stop !== null && Math.abs(order.stop / 2.55 - 0.92) < 0.01);

  // Hard cap: amount_usd > maxNotionalUsd is still refused
  await refuses(
    r.bridge.order({
      ticker: "WXYZ",
      quick: true,
      amount_usd: 1500,
    }),
    422,
    "too_large",
  );
});

test("quick controls: max_spread_pct refuses wide pre-market spreads and missing bids", async (t) => {
  const r = await rig(t, {
    config: (c) => {
      c.order.amountUsd = 500;
      c.limits.maxNotionalUsd = 1000;
    },
    world: (w) => {
      w.bids.set("ABCD", 2.35);
      w.asks.set("ABCD", 2.5); // 6.0% spread!
    },
  });

  await refuses(
    r.bridge.order({
      ticker: "ABCD",
      quick: true,
      max_spread_pct: 3,
    }),
    422,
    "wide_spread",
    /6\.0%/,
  );
  assert.equal(r.world.allPlaced().length, 0);

  // Missing bid (TWS -1) also refused when spread guard is active
  r.world.bids.set("ABCD", -1);
  await refuses(
    r.bridge.order({
      ticker: "ABCD",
      quick: true,
      max_spread_pct: 3,
    }),
    422,
    "wide_spread",
    /no live bid/i,
  );
});

test("quick controls: custom price limit (quick: true, entry: limit, limit_price) rests at exact price and supports /arm", async (t) => {
  const r = await rig(t, {
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.entryLimitOffsetPct = 0.5;
      c.limits.maxNotionalUsd = 1000;
    },
    world: (w) => {
      w.asks.set("ABCD", 2.42);
    },
  });

  // 1. Plain resting limit at exact custom price $2.35 (0% offset, $300 size, +25%/-8%, 30m GTD)
  const lim = await r.bridge.order({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    limit_price: 2.35,
    amount_usd: 300,
    take_profit_pct: 25,
    stop_pct: 8,
    valid_sec: 1800,
  });
  assert.equal(lim.entry, "limit");
  assert.equal(lim.limit, 2.35, "exact custom price with 0% offset");
  assert.equal(lim.qty, Math.floor(300 / 2.35));
  assert.ok(lim.take_profit !== null && Math.abs(lim.take_profit / 2.35 - 1.25) < 0.01);
  assert.ok(lim.stop !== null && Math.abs(lim.stop / 2.35 - 0.92) < 0.01);

  // Cancel it so we can test /arm on the same ticker at custom price
  await r.bridge.cancel({ order_id: lim.order_id });
  r.world.current.emit("orderStatus", lim.order_id, "Cancelled", 0, lim.qty, 0, 0, 0, 0, 1, "", 0);
  await until(() => r.bridge.orders()[0]?.status === "Cancelled", "limit cancelled");

  // 2. Armed bounce at exact custom price $2.35 with custom $300 size
  const armed = await r.bridge.arm({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    limit_price: 2.35,
    amount_usd: 300,
    take_profit_pct: 25,
    stop_pct: 8,
    bounce_pct: 2,
    max_dip_pct: 5,
    reclaim_target: true,
    valid_sec: 1800,
  });
  assert.equal(armed.target, 2.35);
  assert.equal(armed.amount_usd, 300);
  assert.equal(armed.take_profit_pct, 25);
  assert.equal(armed.stop_pct, 8);
});
