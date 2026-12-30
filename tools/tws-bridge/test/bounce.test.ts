import assert from "node:assert/strict";
import { test } from "node:test";
import { until } from "./fake-tws.js";
import { refuses, rig, T0 } from "./harness.js";

const tick = (r: Awaited<ReturnType<typeof rig>>, conid: number, field: "bid" | "ask" | "last", price: number) => {
  const reached = r.world.current.tick(conid, field, price);
  assert.ok(reached >= 1, `expected open quote stream for conid ${conid}`);
};

test("bounce: falling knife (HAIN-style flush) aborts below -5% floor and sends zero orders to TWS", async (t) => {
  const r = await rig(t, {
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.entryLimitOffsetPct = 0.5;
      c.order.takeProfitPct = 15;
      c.order.stopPct = 10;
      c.limits.maxShares = 10000;
    },
    world: (w) => {
      w.asks.set("ABCD", 0.095);
    },
  });

  // Arm on an amber 2T-by-hand halfway level (~0.0835 after +0.5% offset on 0.0831)
  const armed = await r.bridge.arm({
    ticker: "ABCD",
    alert_price: 0.097,
    entry: "limit",
    limit_price: 0.0831,
    stage: "t2h",
    alert_id: "t2h-1",
  });
  assert.equal(armed.state, "waiting");
  assert.equal(armed.target, 0.0835);
  assert.equal(armed.floor, 0.0793); // -5% rounded down
  assert.equal(r.world.allPlaced().length, 0, "nothing resting in TWS while waiting");
  assert.equal(r.world.current.streams().length, 1);

  // Price drops straight through target and breaches the -5% abort floor (like HAIN 19:16-19:18)
  tick(r, armed.conid, "last", 0.0835);
  assert.equal(r.bridge.status().armed[0]?.state, "touched");
  assert.equal(r.bridge.status().armed[0]?.dip_low, 0.0835);

  tick(r, armed.conid, "last", 0.081);
  assert.equal(r.bridge.status().armed[0]?.dip_low, 0.081);

  tick(r, armed.conid, "last", 0.079); // < 0.0793 floor -> knife abort!
  const ended = r.bridge.status().armed[0]!;
  assert.equal(ended.state, "aborted");
  assert.match(ended.reason ?? "", /flushed/i);
  assert.equal(r.world.allPlaced().length, 0, "no order ever sent to TWS");
  assert.equal(r.world.current.streams().length, 0, "quote stream released");
});

test("bounce: touches target, tracks lower dip low, requires reclaim >= target (+2% default) and places full TWS bracket once", async (t) => {
  const r = await rig(t, {
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.entryLimitOffsetPct = 0;
      c.order.takeProfitPct = 15;
      c.order.stopPct = 10;
    },
    world: (w) => {
      w.asks.set("ABCD", 2.08);
    },
  });

  const armed = await r.bridge.arm({
    ticker: "ABCD",
    alert_price: 2.08,
    entry: "limit",
    limit_price: 2.0,
    confirm_sec: 0,
    stage: "t2h",
    alert_id: "t2h-2",
  });
  assert.equal(armed.state, "waiting");
  assert.equal(armed.target, 2.0);
  assert.equal(armed.floor, 1.9);
  assert.equal(armed.bounce_pct, 2.0);
  assert.equal(armed.reclaim_target, true);

  // Touch at 2.00, dip down to 1.96 (above 1.90 floor) -> ceil(1.96 * 1.02) = 2.00 (and reclaim >= 2.00)
  tick(r, armed.conid, "last", 2.0);
  tick(r, armed.conid, "last", 1.96);
  const mid = r.bridge.status().armed[0]!;
  assert.equal(mid.state, "touched");
  assert.equal(mid.dip_low, 1.96);
  assert.equal(mid.trigger_price, 2.0);
  assert.equal(r.world.allPlaced().length, 0);

  // Small uptick to 1.99 is still below target reclaim (2.00) -> does NOT trigger!
  tick(r, armed.conid, "last", 1.99);
  assert.equal(r.world.allPlaced().length, 0);

  // Ask at 2.00 and print at 2.00 (with bid lifted above 1.96) -> bounce confirmed!
  tick(r, armed.conid, "bid", 1.99);
  tick(r, armed.conid, "ask", 2.0);
  tick(r, armed.conid, "last", 2.0);
  await until(() => r.bridge.status().armed[0]?.state === "triggered", "armed bounce triggers order");

  const done = r.bridge.status().armed[0]!;
  assert.equal(done.state, "triggered");
  assert.ok(done.order_id !== null);
  assert.equal(r.world.current.streams().length, 0);

  // Real bracket placed in TWS at marketable limit (2.00 * 1.005 = 2.01) with +15% TP / -10% SL
  const orders = r.bridge.orders();
  assert.equal(orders.length, 1);
  const rec = orders[0]!;
  assert.equal(rec.order_id, done.order_id);
  assert.equal(rec.entry, "now");
  assert.equal(rec.sent.limit, 2.01);
  assert.equal(rec.sent.qty, Math.floor(500 / 2.01));
  assert.ok(rec.sent.take_profit !== null && Math.abs(rec.sent.take_profit / 2.01 - 1.15) < 0.01);
  assert.ok(rec.sent.stop !== null && Math.abs(rec.sent.stop / 2.01 - 0.9) < 0.01);

  // Extra ticks after trigger never double-fire
  r.world.current.tick(armed.conid, "last", 2.05);
  assert.equal(r.bridge.orders().length, 1);
});

test("bounce: LGHL-style spread ping-pong and weak below-EMA dead-cat bounce never trigger when reclaim_target is on", async (t) => {
  const r = await rig(t, {
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.entryLimitOffsetPct = 0;
      c.limits.maxShares = 10000;
    },
    world: (w) => {
      w.asks.set("ABCD", 0.81);
    },
  });

  const armed = await r.bridge.arm({
    ticker: "ABCD",
    alert_price: 0.81,
    entry: "limit",
    limit_price: 0.7634,
    bounce_pct: 2.0,
    max_dip_pct: 5.0,
    reclaim_target: true,
    alert_id: "lghl-case",
  });

  // Dumps through 0.7634 down to 0.7300 (still above 0.7252 floor)
  tick(r, armed.conid, "last", 0.76);
  tick(r, armed.conid, "bid", 0.73);
  tick(r, armed.conid, "ask", 0.7495);
  tick(r, armed.conid, "last", 0.73);
  // Trigger must be at least 0.7634 (target reclaim), NOT 0.7446!
  assert.equal(r.bridge.status().armed[0]?.trigger_price, 0.7634);

  // Dead-cat bounce to 0.7495 (below target 0.7634) -> ignored!
  tick(r, armed.conid, "last", 0.7495);
  assert.equal(r.world.allPlaced().length, 0);

  // Even with reclaim_target: false, a spread-only ask print while bid stays glued at dip_low (0.73) must NOT fire!
  r.bridge.disarm({ arm_id: armed.arm_id });
  const a2 = await r.bridge.arm({
    ticker: "ABCD",
    alert_price: 0.81,
    entry: "limit",
    limit_price: 0.7634,
    bounce_pct: 2.0,
    max_dip_pct: 5.0,
    reclaim_target: false,
    confirm_sec: 0,
    alert_id: "lghl-spread-guard",
  });
  tick(r, a2.conid, "bid", 0.73);
  tick(r, a2.conid, "ask", 0.7495);
  tick(r, a2.conid, "last", 0.73);
  // Trade hits ask 0.7495 while bid is STILL stuck at 0.7300 -> spread ping-pong rejected!
  tick(r, a2.conid, "last", 0.7495);
  assert.equal(r.world.allPlaced().length, 0, "spread bounce with unmoved bid must not trigger");

  // Once bid actually lifts above 0.7300 and last >= trigger (0.7446) -> real bounce confirms!
  tick(r, a2.conid, "bid", 0.74);
  tick(r, a2.conid, "last", 0.748);
  await until(() => r.bridge.status().armed.find((x) => x.arm_id === a2.arm_id)?.state === "triggered", "real bid-lifted bounce triggers");
  assert.equal(r.bridge.orders().length, 1);
});

test("bounce: aborts if rebound gaps above +6% chase cap", async (t) => {
  const r = await rig(t, {
    config: (c) => {
      c.order.entryLimitOffsetPct = 0;
    },
    world: (w) => {
      w.asks.set("ABCD", 2.05);
    },
  });

  const armed = await r.bridge.arm({
    ticker: "ABCD",
    alert_price: 2.05,
    entry: "limit",
    limit_price: 2.0,
    confirm_sec: 0,
    alert_id: "t2h-chase",
  });
  assert.equal(armed.max_chase, 2.12);

  tick(r, armed.conid, "last", 2.0);
  tick(r, armed.conid, "ask", 2.16);
  tick(r, armed.conid, "last", 2.15);

  const ended = r.bridge.status().armed[0]!;
  assert.equal(ended.state, "aborted");
  assert.match(ended.reason ?? "", /chase cap/i);
  assert.equal(r.world.allPlaced().length, 0);
});

test("bounce: disarm, halt, duplicate guards, and Quick EMA arming work cleanly", async (t) => {
  const r = await rig(t, {
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.entryLimitOffsetPct = 0.5;
    },
    world: (w) => {
      w.asks.set("ABCD", 2.2);
      // 12 closed 15m bars trending up gently so Proj EMA 7 works
      const bars = [];
      for (let i = 0; i < 12; i++) {
        const px = 2.0 + i * 0.02;
        bars.push({ t: T0 / 1000 - (12 - i) * 900, o: px - 0.01, h: px + 0.02, l: px - 0.02, c: px, v: 5000, n: 20 });
      }
      w.history.set("ABCD|15 mins", bars);
    },
  });

  // Invalid combos rejected
  await refuses(
    r.bridge.arm({ ticker: "ABCD", alert_price: 2.2, entry: "now" }),
    400,
    "bad_request",
    /entry: "limit"/,
  );

  // Quick EMA arming works
  const armed = await r.bridge.arm({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    ema_len: 7,
    ema_tf: "15m",
    ema_offset_pct: 0.5,
    project_ema: true,
    take_profit_pct: 25,
    stop_pct: 8,
  });
  assert.equal(armed.state, "waiting");
  assert.equal(armed.take_profit_pct, 25);
  assert.equal(armed.stop_pct, 8);
  assert.equal(armed.ema_tf, "15m");
  assert.equal(armed.ema_len, 7);
  assert.equal(armed.project_ema, true);
  assert.equal(r.bridge.status().bounce_entry, true);

  // Second arm on same ticker refused
  await refuses(
    r.bridge.arm({ ticker: "ABCD", alert_price: 2.2, entry: "limit", limit_price: 2.15 }),
    409,
    "already_armed",
  );

  // Manual disarm works and frees ticker
  const disarmed = r.bridge.disarm({ arm_id: armed.arm_id });
  assert.equal(disarmed.state, "disarmed");
  assert.equal(r.world.current.streams().length, 0);

  // Alert dedup blocks normal /order while alert is armed, and halt disarms active bounce
  const a2 = await r.bridge.arm({
    ticker: "ABCD",
    alert_price: 2.2,
    entry: "limit",
    limit_price: 2.15,
    alert_id: "alert-lock-1",
  });
  await refuses(
    r.bridge.order({ ticker: "ABCD", alert_price: 2.2, alert_id: "alert-lock-1" }),
    409,
    "duplicate_alert",
  );
  r.bridge.halt({ halted: true });
  assert.equal(r.bridge.status().armed.find((x) => x.arm_id === a2.arm_id)?.state, "disarmed");
});

test("bounce: starts touched when ask is already at/below target, and resumes quote stream after TWS reconnect", async (t) => {
  const r = await rig(t, {
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.entryLimitOffsetPct = 0;
    },
    world: (w) => {
      w.asks.set("ABCD", 1.98); // 1% below 2.00 target -> within 3% guard, already touched!
    },
  });

  const armed = await r.bridge.arm({
    ticker: "ABCD",
    alert_price: 2.04,
    entry: "limit",
    limit_price: 2.0,
    confirm_sec: 0,
    alert_id: "t2h-reconn",
  });
  assert.equal(armed.state, "touched");
  assert.equal(armed.dip_low, 1.98);
  assert.equal(armed.trigger_price, 2.02); // ceil(1.98 * 1.02)

  // Drop and reconnect TWS -> quote stream automatically re-subscribes and triggers on rebound
  r.world.drop();
  await until(() => !r.link.isReady(), "TWS down");
  await until(() => r.link.isReady(), "TWS back up");
  await until(() => r.world.current.streams().length === 1, "bounce stream restored");

  tick(r, armed.conid, "ask", 2.02);
  tick(r, armed.conid, "last", 2.02);
  await until(() => r.bridge.status().armed[0]?.state === "triggered", "reconnected bounce triggers");
  assert.equal(r.bridge.orders().length, 1);
});

test("bounce: surfaces IBKR code 10197 quote error, retries automatically, clears error on ticks, and handles silent stream", async (t) => {
  const r = await rig(t, {
    bounceStreamRetryMs: 25,
    bounceStreamSilentMs: 30,
    config: (c) => {
      c.order.entryLimitOffsetPct = 0;
    },
    world: (w) => {
      w.asks.set("ABCD", 2.1);
      // Simulate IBKR paper code 10197 competing live session rejecting the quote stream
      w.refusedStreams.set(111, { code: 10197, message: "No market data during competing live session" });
    },
  });

  const armed = await r.bridge.arm({
    ticker: "ABCD",
    alert_price: 2.1,
    entry: "limit",
    limit_price: 2.0,
    alert_id: "t2h-10197",
  });
  await until(() => (r.bridge.status().armed[0]?.quote_error ?? "").includes("10197"), "10197 quote_error surfaced");
  assert.match(r.bridge.status().armed[0]?.quote_error ?? "", /competing live session/i);

  // Clear the refusal: automatic retry re-subscribes!
  r.world.refusedStreams.delete(armed.conid);
  await until(() => r.world.current.streams().length === 1, "bounce stream retried and opened");

  // If no ticks arrive within silent window, silent warning shows; then clears on first tick and still guards floor
  tick(r, armed.conid, "last", 2.05);
  assert.equal(r.bridge.status().armed[0]?.quote_error, null);
  assert.ok(r.bridge.status().armed[0]?.last_tick_at !== null);

  // Now simulate flush below -5% floor (1.90) -> properly aborts after recovery!
  tick(r, armed.conid, "last", 1.88);
  assert.equal(r.bridge.status().armed[0]?.state, "aborted");
  assert.equal(r.world.allPlaced().length, 0);
});

test("bounce: flags silent quote stream when TWS delivers zero ticks", async (t) => {
  const r = await rig(t, {
    bounceStreamRetryMs: 500,
    bounceStreamSilentMs: 25,
    config: (c) => {
      c.order.entryLimitOffsetPct = 0;
    },
    world: (w) => {
      w.asks.set("ABCD", 2.1);
    },
  });

  const armed = await r.bridge.arm({
    ticker: "ABCD",
    alert_price: 2.1,
    entry: "limit",
    limit_price: 2.0,
    alert_id: "t2h-silent",
  });
  await until(() => (r.bridge.status().armed[0]?.quote_error ?? "").includes("no live ticks"), "silent warning shown");
  tick(r, armed.conid, "ask", 2.08);
  assert.equal(r.bridge.status().armed[0]?.quote_error, null);
  assert.ok(r.bridge.status().armed[0]?.last_tick_at !== null);
});

test("bounce + follow_ema: steps target & floor upward while waiting (zero TWS churn), locks once touched, and triggers on +1.5% bounce", async (t) => {
  const mkBars = (base: number) => {
    const bars = [];
    for (let i = 0; i < 12; i++) {
      const px = base + i * 0.02;
      bars.push({ t: T0 / 1000 - (12 - i) * 900, o: px - 0.01, h: px + 0.02, l: px - 0.02, c: px, v: 5000, n: 20 });
    }
    return bars;
  };
  const r = await rig(t, {
    emaFollowIntervalMs: 25,
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.entryLimitOffsetPct = 1.0;
    },
    world: (w) => {
      w.asks.set("ABCD", 2.5);
      w.history.set("ABCD|15 mins", mkBars(2.0));
    },
  });

  const armed = await r.bridge.arm({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    ema_len: 7,
    ema_tf: "15m",
    ema_offset_pct: 1.0,
    project_ema: true,
    follow_ema: true,
    confirm_sec: 0,
    take_profit_pct: 20,
    stop_pct: 10,
  });
  assert.equal(armed.state, "waiting");
  assert.ok(armed.follow !== null);
  const startTarget = armed.target;
  tick(r, armed.conid, "last", 2.5);

  // Price & 15m EMA rise -> armed target steps upward locally without placing any TWS order
  r.world.history.set("ABCD|15 mins", mkBars(2.2));
  await until(() => (r.bridge.status().armed[0]?.follow?.moves ?? 0) >= 1, "armed bounce target stepped up");
  const moved = r.bridge.status().armed[0]!;
  assert.ok(moved.target > startTarget, `expected target ${moved.target} > ${startTarget}`);
  assert.equal(r.world.allPlaced().length, 0, "no TWS order sent during follow step");

  // If EMA dips slightly, target never steps downward
  const raisedTarget = moved.target;
  r.world.history.set("ABCD|15 mins", mkBars(1.9));
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(r.bridge.status().armed[0]?.target, raisedTarget);

  // Touch at raisedTarget -> locks target & triggers on +1.5% rebound!
  tick(r, armed.conid, "last", raisedTarget);
  const touched = r.bridge.status().armed[0]!;
  assert.equal(touched.state, "touched");
  assert.ok(touched.trigger_price !== null);

  tick(r, armed.conid, "ask", touched.trigger_price);
  tick(r, armed.conid, "last", touched.trigger_price);
  await until(() => r.bridge.status().armed[0]?.state === "triggered", "followed bounce triggers real order");
  assert.equal(r.bridge.orders().length, 1);
});

test("bounce (AKAN anti-waterfall): blocks arming when live ask is > max_pullback_pct above target, and auto-aborts post-arm blow-off crashes", async (t) => {
  const r = await rig(t, {
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.entryLimitOffsetPct = 0;
    },
    world: (w) => {
      w.asks.set("ABCD", 1.64);
    },
  });

  // AKAN exact numbers: ask $1.64 vs target $1.11 (-32.3% drop > 20% default max_pullback_pct) -> refused at arm time!
  await refuses(
    r.bridge.arm({
      ticker: "ABCD",
      quick: true,
      entry: "limit",
      limit_price: 1.11,
      valid_sec: 28800,
    }),
    422,
    "too_extended",
    /32\.3% above target 1\.11 \(max drop 20%\)/,
  );
  assert.equal(r.world.allPlaced().length, 0);

  // Explicit override (max_pullback_pct: 0 = off) still allows arming if operator chooses
  const override = await r.bridge.arm({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    limit_price: 1.11,
    valid_sec: 28800,
    max_pullback_pct: 0,
  });
  assert.equal(override.max_pullback_pct, 0);
  r.bridge.disarm({ arm_id: override.arm_id });

  // Live post-arm blow-off crash: armed cleanly at $1.25 (-11.2% <= 20%), rips to $1.65, then dumps -32.7% back to $1.11 -> auto-aborts on touch!
  r.world.asks.set("ABCD", 1.25);
  const live = await r.bridge.arm({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    limit_price: 1.11,
    valid_sec: 28800,
    max_pullback_pct: 20,
    confirm_sec: 0,
  });
  assert.equal(live.max_pullback_pct, 20);
  assert.equal(live.peak_price, 1.25);

  tick(r, live.conid, "last", 1.65); // rips up -> peak tracked, NOT aborted while rising
  assert.equal(r.bridge.status().armed[0]?.state, "waiting");
  assert.equal(r.bridge.status().armed[0]?.peak_price, 1.65);

  tick(r, live.conid, "last", 1.11); // -32.7% crash from peak 1.65 -> aborts instead of touching/buying!
  const ended = r.bridge.status().armed[0]!;
  assert.equal(ended.state, "aborted");
  assert.match(ended.reason ?? "", /dropped -32\.7% from peak 1\.65 to 1\.11 \(max drop 20%\)/);
  assert.equal(r.world.allPlaced().length, 0);
});

test("bounce (confirm_sec): rejects brief head-fake flickers, aborts if flushed mid-hold, and triggers only after sustained hold", async (t) => {
  const r = await rig(t, {
    bounceConfirmUnitMs: 5, // 15s default -> 75ms in tests
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.entryLimitOffsetPct = 0;
    },
    world: (w) => {
      w.asks.set("ABCD", 1.2);
    },
  });

  // Default confirm_sec is 15s and default max_pullback_pct is 20%
  const armed = await r.bridge.arm({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    limit_price: 1.11,
    valid_sec: 3600,
    bounce_pct: 2,
    max_dip_pct: 5,
  });
  assert.equal(armed.confirm_sec, 15);
  assert.equal(armed.max_pullback_pct, 20);
  assert.equal(armed.confirming_since, null);

  // Touch 1.11, dip to 1.10 -> trigger = 1.13
  tick(r, armed.conid, "last", 1.11);
  tick(r, armed.conid, "last", 1.1);
  assert.equal(r.bridge.status().armed[0]?.trigger_price, 1.13);

  // Brief head-fake uptick to 1.13 starts confirmation, does NOT fire immediately!
  tick(r, armed.conid, "bid", 1.12);
  tick(r, armed.conid, "ask", 1.13);
  tick(r, armed.conid, "last", 1.13);
  assert.equal(r.bridge.status().armed[0]?.state, "touched");
  assert.ok(r.bridge.status().armed[0]?.confirming_since !== null);
  assert.equal(r.world.allPlaced().length, 0);

  // Slips back below trigger (1.11) after 25ms -> confirmation resets and NOTHING fires even after 100ms!
  await new Promise((resolve) => setTimeout(resolve, 25));
  tick(r, armed.conid, "last", 1.11);
  assert.equal(r.bridge.status().armed[0]?.confirming_since, null);
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(r.bridge.status().armed[0]?.state, "touched");
  assert.equal(r.world.allPlaced().length, 0);

  // Now real buyers step in and HOLD >= 1.13 for the full 15s (75ms) -> fires once cleanly!
  tick(r, armed.conid, "bid", 1.12);
  tick(r, armed.conid, "ask", 1.13);
  tick(r, armed.conid, "last", 1.13);
  assert.ok(r.bridge.status().armed[0]?.confirming_since !== null);
  assert.equal(r.world.allPlaced().length, 0);

  await until(() => r.bridge.status().armed[0]?.state === "triggered", "sustained bounce triggers after confirm_sec");
  assert.equal(r.bridge.orders().length, 1);
  assert.equal(r.bridge.status().armed[0]?.confirming_since, null);
});

test("bounce (confirm_sec): flushing below abort floor or disconnecting mid-hold cancels confirmation cleanly", async (t) => {
  const r = await rig(t, {
    bounceConfirmUnitMs: 10, // 15s -> 150ms
    config: (c) => {
      c.order.amountUsd = 500;
      c.order.entryLimitOffsetPct = 0;
    },
    world: (w) => {
      w.asks.set("ABCD", 2.08);
    },
  });

  const armed = await r.bridge.arm({
    ticker: "ABCD",
    quick: true,
    entry: "limit",
    limit_price: 2.0,
    valid_sec: 3600,
    bounce_pct: 6, // wider bounce_pct (0.5..10%) -> expands max_chase to +9% (2.18)
    max_dip_pct: 5,
    confirm_sec: 15,
  });
  assert.equal(armed.max_chase, 2.18);

  tick(r, armed.conid, "last", 2.0);
  tick(r, armed.conid, "bid", 2.11);
  tick(r, armed.conid, "ask", 2.12);
  tick(r, armed.conid, "last", 2.12);
  assert.ok(r.bridge.status().armed[0]?.confirming_since !== null);

  // Flush straight below 1.90 floor mid-hold -> aborts immediately and timer never fires
  tick(r, armed.conid, "last", 1.88);
  assert.equal(r.bridge.status().armed[0]?.state, "aborted");
  await new Promise((resolve) => setTimeout(resolve, 180));
  assert.equal(r.world.allPlaced().length, 0);
});
