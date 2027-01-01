import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { ArmedStore } from "../src/armed-store.js";
import { Bridge } from "../src/bridge.js";
import { defaultConfig } from "../src/config.js";
import type { Config } from "../src/config.js";
import { BridgeError } from "../src/errors.js";
import { MemoryJournal } from "../src/journal.js";
import type { Journal } from "../src/journal.js";
import { TwsLink } from "../src/link.js";
import { FakeTws, until } from "./fake-tws.js";

export const TOKEN = "ab".repeat(32);

/** 2026-11-25 10:00 in New York (EST, UTC-5): a Wednesday morning. */
export const T0 = Date.parse("2026-11-25T15:00:00Z");

export interface RigOptions {
  config?: (config: Config) => void;
  world?: (world: FakeTws) => void;
  /** Wait for the fake TWS connection before returning (default true). */
  connect?: boolean;
  journal?: Journal;
  ackWaitMs?: number;
  contractTimeoutMs?: number;
  /** How long a `/sell` waits for the positions (default here: 40 ms). */
  positionTimeoutMs?: number;
  /** How long a buy waits for the settled cash (`auto.checkCash`; default here: 40 ms). */
  cashTimeoutMs?: number;
  /** How long live 1-second RVD history waits (default here: 25 ms). */
  secondCandlesTimeoutMs?: number;
  /** How long a `/sell` waits for a cancel it sent to be confirmed (default here: 300 ms). */
  cancelWaitMs?: number;
  /** How long a `/sell` gives TWS to say what became of the exits (default here: 15 ms). */
  exitsSettleMs?: number;
  /**
   * How long a sell order may stay working on an order that holds nothing before the bridge
   * cancels it. Default here: a minute, so it plays no part in a test that does not ask for it.
   */
  exitGraceMs?: number;
  /** The gap between the bridge's own background messages (default here: 1 ms). */
  backgroundGapMs?: number;
  /** After IB holds a bracket's exits: how soon they are sent anew (default here: 2 ms), how often it is tried again (2 ms), how many times (default here: 30). */
  repairDelayMs?: number;
  repairRetryMs?: number;
  repairTries?: number;
  /** …and how long TWS has to report the new stop working (default here: 40 ms). */
  repairConfirmMs?: number;
  /** How long the display-group report waits for the groups to answer (default here: 1 s). */
  groupReportMs?: number;
  /** How long a quote read goes on listening after TWS's first answer (default here: 0, the first answer is used). */
  quoteSettleMs?: number;
  /** How long a display group's ticker lookup may take (default here: 1 s). */
  groupLookupTimeoutMs?: number;
  /** How often an auto-following EMA buy checks TWS candles (default here: 0 = off unless set). */
  emaFollowIntervalMs?: number;
  bounceStreamRetryMs?: number;
  bounceStreamSilentMs?: number;
  bounceConfirmUnitMs?: number;
  armedStore?: ArmedStore;
  now?: number;
  saveHalted?: (halted: boolean) => void;
}

export interface Rig {
  world: FakeTws;
  config: Config;
  clock: { now: number };
  journal: MemoryJournal;
  link: TwsLink;
  bridge: Bridge;
  /** Every value the bridge asked to have saved as `halted`. */
  saved: boolean[];
  /** Every line the bridge printed on its console. */
  said: string[];
}

/** A bridge wired to a fake TWS, a movable clock and an in-memory log. */
export async function rig(t: TestContext, options: RigOptions = {}): Promise<Rig> {
  const world = new FakeTws();
  options.world?.(world);
  const config = defaultConfig(TOKEN);
  options.config?.(config);
  const clock = { now: options.now ?? T0 };
  const memory = new MemoryJournal();
  const saved: boolean[] = [];
  const said: string[] = [];
  const link = new TwsLink({
    factory: world.factory,
    host: config.tws.host,
    port: config.tws.port,
    clientId: config.tws.clientId,
    reconnectMinMs: 5,
    reconnectMaxMs: 20,
    handshakeTimeoutMs: 1000,
    backgroundGapMs: options.backgroundGapMs ?? 1,
  });
  // A quote read opens a stream; the fake answers that one with the world's bid and ask, and leaves a watch's stream silent.
  const freshQuote = link.freshQuote.bind(link);
  link.freshQuote = (...args) => {
    world.quoteReads += 1;
    try {
      return freshQuote(...args);
    } finally {
      world.quoteReads -= 1;
    }
  };
  const bridge = new Bridge({
    config,
    link,
    journal: options.journal ?? memory,
    version: "0.0.0-test",
    saveHalted: options.saveHalted ?? ((halted) => saved.push(halted)),
    clock: () => clock.now,
    say: (message) => said.push(message),
    ackWaitMs: options.ackWaitMs ?? 0,
    contractTimeoutMs: options.contractTimeoutMs ?? 1000,
    askTimeoutMs: 40,
    positionTimeoutMs: options.positionTimeoutMs ?? 40,
    cashTimeoutMs: options.cashTimeoutMs ?? 40,
    secondCandlesTimeoutMs: options.secondCandlesTimeoutMs ?? 25,
    emaFollowIntervalMs: options.emaFollowIntervalMs ?? 0,
    cancelWaitMs: options.cancelWaitMs ?? 300,
    exitsSettleMs: options.exitsSettleMs ?? 15,
    exitGraceMs: options.exitGraceMs ?? 60_000,
    quoteSettleMs: options.quoteSettleMs ?? 0,
    repairDelayMs: options.repairDelayMs ?? 2,
    repairRetryMs: options.repairRetryMs ?? 2,
    repairTries: options.repairTries ?? 30,
    repairConfirmMs: options.repairConfirmMs ?? 40,
    groupReportMs: options.groupReportMs ?? 1000,
    groupLookupTimeoutMs: options.groupLookupTimeoutMs ?? 1000,
    ...(options.bounceStreamRetryMs === undefined ? {} : { bounceStreamRetryMs: options.bounceStreamRetryMs }),
    ...(options.bounceStreamSilentMs === undefined ? {} : { bounceStreamSilentMs: options.bounceStreamSilentMs }),
    ...(options.bounceConfirmUnitMs === undefined ? {} : { bounceConfirmUnitMs: options.bounceConfirmUnitMs }),
    ...(options.armedStore === undefined ? {} : { armedStore: options.armedStore }),
  });
  t.after(() => {
    bridge.close();
    link.stop();
  });
  link.start();
  if (options.connect ?? true) await until(() => link.isReady(), "the fake TWS connection");
  return { world, config, clock, journal: memory, link, bridge, saved, said };
}

function isRefusal(status: number, code: string, message?: RegExp): (err: unknown) => boolean {
  return (err) => {
    assert.ok(err instanceof BridgeError, `expected a BridgeError, got ${String(err)}`);
    assert.equal(err.code, code, `code (message: ${err.message})`);
    assert.equal(err.status, status, `status (message: ${err.message})`);
    if (message !== undefined) assert.match(err.message, message);
    return true;
  };
}

/** The promise must reject with this HTTP status and rail code. */
export async function refuses(promise: Promise<unknown>, status: number, code: string, message?: RegExp): Promise<void> {
  await assert.rejects(promise, isRefusal(status, code, message));
}

/** The call must throw with this HTTP status and rail code. */
export function refusesNow(call: () => unknown, status: number, code: string, message?: RegExp): void {
  assert.throws(call, isRefusal(status, code, message));
}

/** A valid `/order` body for the default test ticker. */
export function buy(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ticker: "ABCD", alert_price: 2.5, ...overrides };
}
