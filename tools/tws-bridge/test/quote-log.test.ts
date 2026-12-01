import assert from "node:assert/strict";
import { test } from "node:test";
import { until } from "./fake-tws.js";
import { autoRig, pop, RecordingJournal, W0 } from "./scenes.js";
import type { AutoRig } from "./scenes.js";

// The quote log (`auto.logQuotes`, 2026-11-30): after a yellow POP is decided, the stock's live bid
// and ask are read from TWS once and written as an `auto_quote` line. For the log alone: a read,
// beside the queue, with no say in any decision. The operator: "collect more data, the data which
// can help us build proper conditions and pick high quality moves" (a POP on XHLD that morning
// stood 5% apart between bid and ask, and nothing had written that down).

const SEC = 1000;
const ABCD_CONID = 111;

function quotes(log: RecordingJournal): Array<Record<string, unknown>> {
  return log.lines.filter((line) => line["type"] === "auto_quote");
}

async function logging(t: Parameters<typeof autoRig>[0], mode: "watch" | "on" = "watch", quoteWaitMs = 400): Promise<AutoRig & { log: RecordingJournal }> {
  const log = new RecordingJournal();
  const a = await autoRig(t, { mode, journal: log, quoteWaitMs, config: (config) => (config.auto.logQuotes = true) });
  return { ...a, log };
}

test("quote log: a decided yellow POP has its bid and ask read once; the line carries the spread and the stream is closed", async (t) => {
  const a = await logging(t);
  const decision = await a.send(pop(W0));
  // The decision is made and written before any quote has come: nothing waited for it.
  assert.equal(decision?.action, "would_place");
  assert.deepEqual(quotes(a.log), []);
  await until(() => a.world.streams().length === 1, "the quote stream");
  assert.equal(a.world.streams()[0]?.conId, ABCD_CONID);
  a.world.tick(ABCD_CONID, "last", 2.5);
  a.world.tick(ABCD_CONID, "bid", 2.48);
  assert.deepEqual(quotes(a.log), []); // one side is not a quote yet
  a.world.tick(ABCD_CONID, "ask", 2.52);
  await a.auto.quotesIdle();
  const [line] = quotes(a.log);
  assert.equal(quotes(a.log).length, 1);
  assert.deepEqual(
    { ticker: line?.["ticker"], alert_id: line?.["alert_id"], price: line?.["price"], bid: line?.["bid"], ask: line?.["ask"], last: line?.["last"], spread_pct: line?.["spread_pct"] },
    { ticker: "ABCD", alert_id: decision?.alert_id, price: 2.5, bid: 2.48, ask: 2.52, last: 2.5, spread_pct: 1.6 },
  );
  assert.equal("error" in (line ?? {}), false);
  assert.deepEqual(a.world.streams(), []); // closed as soon as both sides had come
  // …after the decision's own line, and nothing was placed (watch only).
  const steps = a.log.lines.map((entry) => entry["type"]);
  assert.ok(steps.indexOf("auto_decision") < steps.indexOf("auto_quote"));
  assert.deepEqual(a.world.allPlaced(), []);
});

test("quote log: no quote in time is a line of nulls, one side alone gives no spread, and the stream is closed either way", async (t) => {
  const a = await logging(t, "watch", 60);
  await a.send(pop(W0));
  await until(() => a.world.streams().length === 1, "the quote stream");
  await a.auto.quotesIdle();
  assert.deepEqual(a.world.streams(), []);
  const [silent] = quotes(a.log);
  assert.deepEqual([silent?.["bid"], silent?.["ask"], silent?.["last"], silent?.["spread_pct"]], [null, null, null, null]);

  await a.send(pop(W0 + SEC, { ticker: "WXYZ" }));
  await until(() => a.world.streams().length === 1, "the second stream");
  a.world.tick(a.world.streams()[0]?.conId ?? -1, "ask", 3.1);
  await a.auto.quotesIdle();
  const second = quotes(a.log)[1];
  assert.deepEqual([second?.["ticker"], second?.["bid"], second?.["ask"], second?.["spread_pct"]], ["WXYZ", null, 3.1, null]);
  assert.deepEqual(a.world.streams(), []);
});

test("quote log: a skipped POP is read too; a gray POP, the switch off and the mode off read nothing", async (t) => {
  const a = await logging(t);
  // Skipped by the rule (under the floor): still a yellow POP, so its quote is wanted.
  const cheap = await a.send(pop(W0, { ticker: "PENY", price: 0.3 }));
  assert.equal(cheap?.action, "skipped");
  await until(() => a.world.streams().length === 1, "the stream of the skipped POP");
  const conid = a.world.streams()[0]?.conId ?? -1;
  a.world.tick(conid, "bid", 0.29);
  a.world.tick(conid, "ask", 0.31);
  await a.auto.quotesIdle();
  assert.deepEqual([quotes(a.log)[0]?.["ticker"], quotes(a.log)[0]?.["spread_pct"]], ["PENY", 6.67]);

  // A gray POP is counted and left alone.
  await a.send(pop(W0 + SEC, { ticker: "WXYZ", setup: { vol_x: 3, weak: true } }));
  await a.auto.quotesIdle();
  assert.deepEqual(a.world.streams(), []);
  assert.equal(quotes(a.log).length, 1);

  // The switch is off unless config.json sets it.
  const log = new RecordingJournal();
  const b = await autoRig(t, { mode: "watch", journal: log });
  assert.equal(b.config.auto.logQuotes, false);
  assert.equal((await b.send(pop(W0)))?.action, "would_place");
  await b.auto.quotesIdle();
  assert.deepEqual(b.world.streams(), []);
  assert.deepEqual(quotes(log), []);

  // Off: no decision, so no quote.
  const c = await logging(t);
  c.auto.setMode({ mode: "off" });
  await c.send(pop(W0));
  await c.auto.quotesIdle();
  assert.deepEqual(c.world.streams(), []);
  assert.deepEqual(quotes(c.log), []);
});

test("quote log: with TWS gone there is no line; a stock TWS does not know and a stream TWS ends are lines that say so; the decisions stand", async (t) => {
  const a = await logging(t);
  // TWS ends the stream (no data for the stock): the line carries its words.
  const first = await a.send(pop(W0));
  await until(() => a.world.streams().length === 1, "the quote stream");
  a.world.current.streamError(a.world.streams()[0]?.reqId ?? -1, 10197, "No market data during competing live session");
  await a.auto.quotesIdle();
  assert.equal(first?.action, "would_place");
  assert.deepEqual([quotes(a.log)[0]?.["bid"], quotes(a.log)[0]?.["ask"]], [null, null]);
  assert.match(String(quotes(a.log)[0]?.["error"]), /No market data during competing live session \(code 10197\)/);

  // A ticker TWS knows no stock for: watch only still says what it would do, and the quote's line says why it has none.
  const unknown = await a.send(pop(W0 + SEC, { ticker: "NOPE" }));
  await a.auto.quotesIdle();
  assert.equal(unknown?.action, "would_place");
  assert.equal(quotes(a.log).length, 2);
  assert.match(String(quotes(a.log)[1]?.["error"]), /TWS knows no US stock NOPE/);

  // TWS gone: watch only decides as ever, and there is nothing to read and nothing to write.
  a.world.drop();
  await until(() => !a.link.isReady(), "TWS gone");
  const blind = await a.send(pop(W0 + 2 * SEC, { ticker: "WXYZ" }));
  await a.auto.quotesIdle();
  assert.equal(blind?.action, "would_place");
  assert.equal(quotes(a.log).length, 2);
});

test("quote log: on, the buy goes out as it does without it, and the quote is written beside it", async (t) => {
  const a = await logging(t, "on");
  const decision = await a.send(pop(W0));
  assert.equal(decision?.action, "placed");
  const placed = a.world.allPlaced().length;
  assert.ok(placed >= 1);
  await until(() => a.world.streams().some((stream) => stream.conId === ABCD_CONID), "the quote stream");
  a.world.tick(ABCD_CONID, "bid", 2.49);
  a.world.tick(ABCD_CONID, "ask", 2.51);
  await a.auto.quotesIdle();
  assert.deepEqual([quotes(a.log)[0]?.["bid"], quotes(a.log)[0]?.["ask"], quotes(a.log)[0]?.["spread_pct"]], [2.49, 2.51, 0.8]);
  // No order came of the quote, and the one that was placed is as it was.
  assert.equal(a.world.allPlaced().length, placed);
  assert.equal(a.auto.status().decisions[0]?.action, "placed");
});

test("quote log: TWS's old quote first, the fresh one after: the line carries the fresh one, and the first pair beside it", async (t) => {
  // 2026-12-01: every BK read on a stock read at its POP minutes before got that POP's bid and ask back
  // at once (about 0.2 s, no last trade); the read now listens its settle time (half its wait here, 200 ms).
  const a = await logging(t, "watch", 400);
  const decision = await a.send(pop(W0));
  await until(() => a.world.streams().length === 1, "the quote stream");
  a.world.tick(ABCD_CONID, "bid", 2.6);
  a.world.tick(ABCD_CONID, "ask", 2.65);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(quotes(a.log), []); // both sides, but inside the settle time: still listening
  a.world.tick(ABCD_CONID, "bid", 2.48);
  a.world.tick(ABCD_CONID, "ask", 2.52);
  await a.auto.quotesIdle();
  const [line] = quotes(a.log);
  assert.deepEqual(
    [line?.["alert_id"], line?.["bid"], line?.["ask"], line?.["spread_pct"], line?.["first_bid"], line?.["first_ask"]],
    [decision?.alert_id, 2.48, 2.52, 1.6, 2.6, 2.65],
  );
  assert.ok(Number(line?.["waited_ms"]) >= 200, String(line?.["waited_ms"]));
  assert.deepEqual(a.world.streams(), []);

  // A quote that does not change within the settle time is the quote, with no first pair written.
  await a.send(pop(W0 + 1000, { ticker: "WXYZ" }));
  await until(() => a.world.streams().length === 1, "the second stream");
  const conid = a.world.streams()[0]?.conId ?? -1;
  a.world.tick(conid, "bid", 3.0);
  a.world.tick(conid, "ask", 3.02);
  await a.auto.quotesIdle();
  const second = quotes(a.log)[1];
  assert.deepEqual([second?.["bid"], second?.["ask"], "first_bid" in (second ?? {})], [3.0, 3.02, false]);
});
