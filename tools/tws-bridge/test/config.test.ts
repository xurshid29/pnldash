import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  AUTO_DEFAULTS,
  ConfigError,
  defaultConfig,
  loadOrCreateConfig,
  minutesOfDay,
  persistHalted,
  validateConfig,
  windowTrades,
  trailPctAt,
  trailPctFor,
} from "../src/config.js";
import type { AutoConfig, Config } from "../src/config.js";

const TOKEN = "0123456789abcdef".repeat(4);

function tempDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tws-bridge-config-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The defaults with one thing changed, as loose JSON. */
function withChange(change: (config: Record<string, any>) => void): unknown {
  const config = JSON.parse(JSON.stringify(defaultConfig(TOKEN))) as Record<string, any>;
  change(config);
  return config;
}

function problemsOf(raw: unknown): string[] {
  try {
    validateConfig(raw);
  } catch (err) {
    assert.ok(err instanceof ConfigError, String(err));
    return err.problems;
  }
  return [];
}

function assertRefused(raw: unknown, problem: RegExp): void {
  const problems = problemsOf(raw);
  assert.ok(
    problems.some((p) => problem.test(p)),
    `expected a problem matching ${problem}, got ${JSON.stringify(problems)}`,
  );
}

test("the defaults are a valid config with the documented values", () => {
  const config = validateConfig(JSON.parse(JSON.stringify(defaultConfig(TOKEN))));
  assert.deepEqual(config, defaultConfig(TOKEN));
  assert.deepEqual(config.tws, { host: "127.0.0.1", port: 7497, clientId: 77 });
  assert.deepEqual(config.http, { port: 8765 });
  assert.deepEqual(config.allowedOrigins, ["https://pnldash.uz", "http://localhost:5173"]);
  assert.equal(config.displayGroup, 1);
  assert.equal(config.paperOnly, true);
  assert.equal(config.enabled, true);
  assert.equal(config.halted, false);
  assert.deepEqual(config.order, {
    qty: 100,
    priceFrom: "alert",
    limitOffsetPct: 1,
    maxChasePct: 3,
    takeProfitPct: 10,
    stopPct: 5,
    stopLimitOffsetPct: 1,
    useAlertStop: true,
    outsideRth: true,
    maxChases: 5,
    sellOffsetPct: 2,
    amountUsd: 0,
    askFallback: "alert",
    entryStopPct: 3,
    entryStopLimitPct: 1,
    entryValidSec: 300,
    entryLimitOffsetPct: 0.5,
    entryLimitValidSec: 600,
    entryLimitMaxBelowPct: 3,
    watchStop: false,
    quickLimitOffsetPct: 1,
  });
  assert.deepEqual(config.limits, { maxShares: 500, maxNotionalUsd: 1000, maxOrdersPerDay: 20, duplicateWindowSec: 10 });
});

test("config.example.json is the defaults, and is refused as it stands (it has no token)", () => {
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "config.example.json");
  const example = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  assert.equal(example["token"], "");
  assertRefused(example, /token is missing/);
  assert.deepEqual(validateConfig({ ...example, token: TOKEN }), defaultConfig(TOKEN));
});

test("nonsense is refused, each with its own line", () => {
  assertRefused(withChange((c) => (c.order.qty = -100)), /order\.qty must be at least 1/);
  assertRefused(withChange((c) => (c.order.qty = 1.5)), /order\.qty must be a whole number/);
  assertRefused(withChange((c) => (c.order.limitOffsetPct = -1)), /order\.limitOffsetPct must be at least 0/);
  assertRefused(withChange((c) => (c.order.takeProfitPct = -10)), /order\.takeProfitPct must be at least 0/);
  assertRefused(withChange((c) => (c.order.stopPct = -5)), /order\.stopPct must be at least 0/);
  assertRefused(withChange((c) => (c.order.stopPct = 100)), /order\.stopPct must be below 100/);
  assertRefused(withChange((c) => (c.order.stopLimitOffsetPct = -1)), /order\.stopLimitOffsetPct must be at least 0/);
  assertRefused(withChange((c) => (c.order.maxChasePct = -3)), /order\.maxChasePct must be at least 0/);
  assertRefused(withChange((c) => (c.order.entryLimitOffsetPct = -0.1)), /order\.entryLimitOffsetPct must be at least 0/);
  assertRefused(withChange((c) => (c.order.entryLimitOffsetPct = 6)), /order\.entryLimitOffsetPct must be at most 5/);
  assertRefused(withChange((c) => (c.order.entryLimitValidSec = 5)), /order\.entryLimitValidSec must be at least 10/);
  assertRefused(withChange((c) => (c.order.entryLimitValidSec = 60.5)), /order\.entryLimitValidSec must be a whole number/);
  assertRefused(withChange((c) => (c.order.entryLimitMaxBelowPct = -1)), /order\.entryLimitMaxBelowPct must be at least 0/);
  assertRefused(withChange((c) => (c.order.entryLimitMaxBelowPct = 60)), /order\.entryLimitMaxBelowPct must be at most 50/);
  assertRefused(withChange((c) => (c.order.priceFrom = "bid")), /order\.priceFrom must be "alert" or "ask"/);
  assertRefused(withChange((c) => (c.order.outsideRth = "yes")), /order\.outsideRth must be true or false/);
  assertRefused(withChange((c) => (c.order.watchStop = "yes")), /order\.watchStop must be true or false/);
  assertRefused(withChange((c) => (c.limits.maxShares = 0)), /limits\.maxShares must be at least 1/);
  assertRefused(withChange((c) => (c.limits.maxNotionalUsd = -1000)), /limits\.maxNotionalUsd must be above 0/);
  assertRefused(withChange((c) => (c.limits.maxOrdersPerDay = -1)), /limits\.maxOrdersPerDay must be at least 0/);
  assertRefused(withChange((c) => (c.limits.duplicateWindowSec = -10)), /limits\.duplicateWindowSec must be at least 0/);
  assertRefused(withChange((c) => (c.limits.maxNotionalUsd = "1000")), /limits\.maxNotionalUsd must be a number/);
  assertRefused(withChange((c) => (c.tws.port = 0)), /tws\.port must be at least 1/);
  assertRefused(withChange((c) => (c.tws.port = 70000)), /tws\.port must be at most 65535/);
  assertRefused(withChange((c) => (c.tws.host = "")), /tws\.host/);
  assertRefused(withChange((c) => (c.displayGroup = 0)), /displayGroup must be at least 1/);
  assertRefused(withChange((c) => (c.paperOnly = "false")), /paperOnly must be true or false/);
  assertRefused(withChange((c) => (c.halted = 0)), /halted must be true or false/);
  assertRefused([], /must be an object/);
  assertRefused(null, /must be an object/);
});

test("a missing or malformed token is refused", () => {
  assertRefused(withChange((c) => delete c.token), /token is missing/);
  assertRefused(withChange((c) => (c.token = "")), /token is missing or not 64 hex characters/);
  assertRefused(withChange((c) => (c.token = "short")), /token is missing or not 64 hex characters/);
  assertRefused(withChange((c) => (c.token = 12345)), /token is missing or not 64 hex characters/);
});

test("the HTTP port may not clash with TWS's API ports", () => {
  assertRefused(withChange((c) => (c.http.port = 7497)), /http\.port \(7497\) clashes with tws\.port/);
  assertRefused(
    withChange((c) => {
      c.tws.port = 4002;
      c.http.port = 4002;
    }),
    /clashes with tws\.port/,
  );
  // The live TWS port while the bridge is pointed at paper: still not a place to listen.
  assertRefused(withChange((c) => (c.http.port = 7496)), /http\.port \(7496\) is one of the TWS/);
  assertRefused(withChange((c) => (c.http.port = 80)), /http\.port must be at least 1024/);
});

test("client id 0 (TWS's master id) is refused", () => {
  assertRefused(withChange((c) => (c.tws.clientId = 0)), /tws\.clientId must be at least 1/);
});

test("unknown and missing settings are refused, not guessed", () => {
  assertRefused(withChange((c) => (c.papperOnly = false)), /papperOnly is not a known setting/);
  assertRefused(withChange((c) => (c.limits.maxNotional = 500)), /limits\.maxNotional is not a known setting/);
  assertRefused(withChange((c) => delete c.paperOnly), /paperOnly is missing/);
  assertRefused(withChange((c) => delete c.limits.maxOrdersPerDay), /limits\.maxOrdersPerDay is missing/);
  assertRefused(withChange((c) => delete c.order), /order is missing/);
});

test("origins must be exact origins", () => {
  assertRefused(withChange((c) => (c.allowedOrigins = ["*"])), /is not an origin/);
  assertRefused(withChange((c) => (c.allowedOrigins = ["https://pnldash.uz/"])), /is not an origin/);
  assertRefused(withChange((c) => (c.allowedOrigins = ["pnldash.uz"])), /is not an origin/);
  assertRefused(withChange((c) => (c.allowedOrigins = "https://pnldash.uz")), /allowedOrigins must be a list/);
  assert.deepEqual(problemsOf(withChange((c) => (c.allowedOrigins = []))), []);
});

test("settings that would refuse every order are refused at the start", () => {
  assertRefused(withChange((c) => (c.order.limitOffsetPct = 4)), /limitOffsetPct \(4\) is above order\.maxChasePct \(3\)/);
  assertRefused(withChange((c) => (c.order.qty = 600)), /order\.qty \(600\) is above limits\.maxShares \(500\)/);
  // With priceFrom "ask" the offset is measured from the ask, so it may exceed maxChasePct.
  assert.deepEqual(
    problemsOf(
      withChange((c) => {
        c.order.priceFrom = "ask";
        c.order.limitOffsetPct = 4;
      }),
    ),
    [],
  );
});

test("every problem is reported in one go", () => {
  const problems = problemsOf(
    withChange((c) => {
      c.order.qty = -1;
      c.http.port = 7497;
      c.token = "";
    }),
  );
  assert.equal(problems.length, 3);
});

test("first start: config.json is created with a random token, owner-only", (t) => {
  const file = path.join(tempDir(t), "config.json");
  const first = loadOrCreateConfig(file);
  assert.equal(first.created, true);
  assert.match(first.config.token, /^[0-9a-f]{64}$/);
  assert.deepEqual({ ...first.config, token: TOKEN }, defaultConfig(TOKEN));
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  // The second start reads the same file back and does not touch it.
  const before = fs.readFileSync(file, "utf8");
  const second = loadOrCreateConfig(file);
  assert.equal(second.created, false);
  assert.equal(second.config.token, first.config.token);
  assert.equal(fs.readFileSync(file, "utf8"), before);

  // Another first start gets another token.
  const other = loadOrCreateConfig(path.join(tempDir(t), "config.json"));
  assert.notEqual(other.config.token, first.config.token);
});

test("a config.json that is broken is refused, never replaced", (t) => {
  const file = path.join(tempDir(t), "config.json");
  fs.writeFileSync(file, "{ not json");
  assert.throws(() => loadOrCreateConfig(file), (err: unknown) => err instanceof ConfigError && /not valid JSON/.test(err.message));
  assert.equal(fs.readFileSync(file, "utf8"), "{ not json");

  fs.writeFileSync(file, JSON.stringify(withChange((c) => (c.limits.maxShares = -5))));
  assert.throws(() => loadOrCreateConfig(file), ConfigError);
});

test("saving the halt switch changes only `halted` in the file on disk", (t) => {
  const file = path.join(tempDir(t), "config.json");
  const { config } = loadOrCreateConfig(file);

  // The owner edits the file by hand while the bridge runs.
  const edited = JSON.parse(fs.readFileSync(file, "utf8")) as Config;
  edited.limits.maxNotionalUsd = 250;
  fs.writeFileSync(file, JSON.stringify(edited, null, 2));

  persistHalted(file, true);
  const afterHalt = loadOrCreateConfig(file).config;
  assert.equal(afterHalt.halted, true);
  assert.equal(afterHalt.limits.maxNotionalUsd, 250);
  assert.equal(afterHalt.token, config.token);
  assert.equal(afterHalt.paperOnly, true);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(`${file}.tmp`), false);

  persistHalted(file, false);
  assert.equal(loadOrCreateConfig(file).config.halted, false);
});

// ------------------------------------------ settings newer than the file

/** The settings added after the first config.json files were written, with their defaults. */
const NEWER = {
  maxChases: 5,
  sellOffsetPct: 2,
  amountUsd: 0,
  askFallback: "alert",
  entryStopPct: 3,
  entryStopLimitPct: 1,
  entryValidSec: 300,
  entryLimitOffsetPct: 0.5,
  entryLimitValidSec: 600,
  entryLimitMaxBelowPct: 3,
  watchStop: false,
  quickLimitOffsetPct: 1,
} as const;

test("a config.json written before the newer settings existed still loads, each of them at its default", (t) => {
  const old = withChange((c) => {
    for (const key of Object.keys(NEWER)) delete c.order[key];
  }) as Record<string, any>;
  assert.deepEqual(Object.keys(old["order"]), [
    "qty",
    "priceFrom",
    "limitOffsetPct",
    "maxChasePct",
    "takeProfitPct",
    "stopPct",
    "stopLimitOffsetPct",
    "useAlertStop",
    "outsideRth",
  ]);
  assert.deepEqual(problemsOf(old), []);
  assert.deepEqual(validateConfig(old), defaultConfig(TOKEN));
  assert.deepEqual(
    Object.fromEntries(Object.keys(NEWER).map((key) => [key, (validateConfig(old).order as unknown as Record<string, unknown>)[key]])),
    NEWER,
  );

  // From the file on disk, as the running installation has it: it loads, and is not rewritten.
  const file = path.join(tempDir(t), "config.json");
  fs.writeFileSync(file, `${JSON.stringify(old, null, 2)}\n`, { mode: 0o600 });
  const before = fs.readFileSync(file, "utf8");
  const loaded = loadOrCreateConfig(file);
  assert.equal(loaded.created, false);
  assert.deepEqual(loaded.config, defaultConfig(TOKEN));
  assert.equal(fs.readFileSync(file, "utf8"), before);

  // Saving the halt switch leaves it loadable, and still does not write the newer settings in.
  persistHalted(file, true);
  assert.equal(loadOrCreateConfig(file).config.halted, true);
  assert.deepEqual(Object.keys((JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, any>)["order"]), Object.keys(old["order"]));

  // Any one of them may be there without the others.
  for (const [key, value] of [["maxChases", 3], ["sellOffsetPct", 1.5], ["amountUsd", 400], ["askFallback", "none"], ["watchStop", true]] as const) {
    const some = JSON.parse(JSON.stringify(old)) as Record<string, any>;
    some["order"][key] = value;
    assert.deepEqual(validateConfig(some).order, { ...defaultConfig(TOKEN).order, [key]: value });
  }
});

test("only the newer settings may be missing: the others are still required, and a typo is still refused", () => {
  assertRefused(withChange((c) => delete c.order.stopPct), /order\.stopPct is missing/);
  assertRefused(withChange((c) => delete c.order.qty), /order\.qty is missing/);
  assertRefused(withChange((c) => delete c.limits.maxShares), /limits\.maxShares is missing/);
  assertRefused(withChange((c) => (c.order.maxChase = 3)), /order\.maxChase is not a known setting/);
  assertRefused(withChange((c) => (c.order.sellOffset = 2)), /order\.sellOffset is not a known setting/);
  assertRefused(withChange((c) => (c.order.amountUSD = 400)), /order\.amountUSD is not a known setting/);
  // They are settings of `order`, nowhere else.
  assertRefused(withChange((c) => (c.maxChases = 3)), /^maxChases is not a known setting$/);
  assertRefused(withChange((c) => (c.limits.amountUsd = 400)), /limits\.amountUsd is not a known setting/);
});

test("the newer settings are checked like the others", () => {
  assertRefused(withChange((c) => (c.order.maxChases = -1)), /order\.maxChases must be at least 0/);
  assertRefused(withChange((c) => (c.order.maxChases = 21)), /order\.maxChases must be at most 20/);
  assertRefused(withChange((c) => (c.order.maxChases = 2.5)), /order\.maxChases must be a whole number/);
  assertRefused(withChange((c) => (c.order.maxChases = "5")), /order\.maxChases must be a number/);
  assertRefused(withChange((c) => (c.order.maxChases = null)), /order\.maxChases must be a number/);
  assertRefused(withChange((c) => (c.order.sellOffsetPct = 0)), /order\.sellOffsetPct must be at least 0\.1/);
  assertRefused(withChange((c) => (c.order.sellOffsetPct = 0.05)), /order\.sellOffsetPct must be at least 0\.1/);
  assertRefused(withChange((c) => (c.order.sellOffsetPct = 20.5)), /order\.sellOffsetPct must be at most 20/);
  assertRefused(withChange((c) => (c.order.amountUsd = -400)), /order\.amountUsd must be at least 0/);
  assertRefused(withChange((c) => (c.order.amountUsd = "400")), /order\.amountUsd must be a number/);
  assertRefused(withChange((c) => (c.order.askFallback = "bid")), /order\.askFallback must be "alert" or "none"/);
  assertRefused(withChange((c) => (c.order.askFallback = true)), /order\.askFallback must be "alert" or "none"/);
  assertRefused(withChange((c) => (c.order.askFallback = null)), /order\.askFallback must be "alert" or "none"/);

  // The edges are allowed: 0 switches chasing (or dollar sizing) off.
  for (const [key, value] of [["maxChases", 0], ["maxChases", 20], ["sellOffsetPct", 0.1], ["sellOffsetPct", 20], ["amountUsd", 0], ["askFallback", "none"]] as const) {
    assert.deepEqual(problemsOf(withChange((c) => (c.order[key] = value))), [], `${key} = ${value}`);
  }
});

test("order.amountUsd may not be above limits.maxNotionalUsd", () => {
  assertRefused(
    withChange((c) => (c.order.amountUsd = 1500)),
    /^order\.amountUsd \(1500\) is above limits\.maxNotionalUsd \(1000\): an order may not cost more than that$/,
  );
  assert.deepEqual(problemsOf(withChange((c) => (c.order.amountUsd = 1000))), []);
  assert.deepEqual(
    problemsOf(
      withChange((c) => {
        c.order.amountUsd = 400;
        c.limits.maxNotionalUsd = 400;
      }),
    ),
    [],
  );
  assert.equal(validateConfig(withChange((c) => (c.order.amountUsd = 400))).order.amountUsd, 400);
});

// ------------------------------------------------------------ the automation

/** The operator's rule (2026-11-28), as the defaults hold it. */
const AUTO_RULE: AutoConfig = {
  // One range: 04:00 to 05:00 New York, $400 a buy, $2,000 of buys that may fill (5 trades).
  windows: [{ start: "04:00", end: "05:00", amountUsd: 400, budgetUsd: 2000 }],
  // "with 5 waiting"
  maxWaiting: 5,
  maxOrdersPerDay: 60,
  // no money limit and no cash check: off until set (2026-12-03)
  cashUsd: 0,
  checkCash: false,
  entryStopPct: 5,
  entryStopLimitPct: 1,
  entryValidSec: 300,
  entryUnfilledSec: 0,
  entryFrom: "close",
  entryOverHighPct: 1,
  maxTriggerGapPct: 0,
  takeProfitPct: 20,
  stopPct: 10,
  stopLimitOffsetPct: 3,
  // The exit chosen later the same day: half at the take-profit, the stop to the entry at +10%,
  // then the rest trails 20% under the high.
  takeProfitPortion: 0.5,
  stopToEntryAtPct: 10,
  trailPct: 20,
  trailSteps: [],
  // the take-profit left open over the band: off until set (2026-12-06)
  runOverBand: false,
  runStopPct: 10,
  runCeilingPct: 100,
  runBandMinutes: 3,
  earlyCut: "off",
  earlyCutUnderPct: 3,
  earlyCutUpPct: 3,
  maxAlertAgeSec: 60,
  // "maybe we ignore below $0.5?" (the same day, after the build)
  minPrice: 0.5,
  // The two conditions of 2026-11-29 are off unless config.json sets them.
  minRanPct: 0,
  minRvol1: 0,
  // …and so is the Bollinger filter of the same day.
  maxBandWidthPct: 0,
  needCloseOverBand: false,
  // no spread rule until set (2026-12-04)
  maxSpreadPct: 0,
  logQuotes: false,
  saveCandles: false,
  saveFineCandles: false,
  // every candle's alerts are traded until a candle is named (2026-12-10)
  popCandleMinutes: 0,
  // the delta entry watch of 2026-12-11: off unless config.json switches it on; its numbers are the operator's rule
  deltaEntryWatch: false,
  deltaEntryCutPct: 20,
  deltaEntryWaitMin: 15,
  // the delta watch of 2026-12-07: off unless config.json switches it on
  deltaWatch: false,
  // The BK channel of 2026-12-01: off unless config.json switches it on; its rule's numbers are the operator's.
  backWatch: false,
  backMaxCandles: 10,
  backMaxBandWidthPct: 9.6,
  backLimitPct: 0.5,
  backTakeProfitPct: 7,
  backStopPct: 5,
  backBuy: false,
  backValidSec: 60,
  backMaxChasePct: 6,
  backNeedGreenPop: false,
  backAnyPop: false,
  backNeedClose: false,
  backExit: "back",
  backPerTicker: 1,
  backTrailSteps: [],
  paperOnly: true,
  tpGraceMs: 1500,
  stopGraceMs: 1000,
  resellMs: 2000,
};

test("auto: the defaults are the operator's rule, and a config.json without an auto section runs on them", (t) => {
  assert.deepEqual(AUTO_DEFAULTS, AUTO_RULE);
  assert.deepEqual(defaultConfig(TOKEN).auto, AUTO_RULE);
  const old = withChange((c) => delete c.auto) as Record<string, unknown>;
  assert.equal("auto" in old, false);
  assert.deepEqual(problemsOf(old), []);
  assert.deepEqual(validateConfig(old).auto, AUTO_RULE);
  assert.deepEqual(validateConfig(old), defaultConfig(TOKEN));
  // An empty section is the same.
  assert.deepEqual(validateConfig({ ...old, auto: {} }).auto, AUTO_RULE);

  // From a file on disk, as the running installation has it: it loads and is not rewritten.
  const file = path.join(tempDir(t), "config.json");
  fs.writeFileSync(file, `${JSON.stringify(old, null, 2)}\n`, { mode: 0o600 });
  const before = fs.readFileSync(file, "utf8");
  assert.deepEqual(loadOrCreateConfig(file).config.auto, AUTO_RULE);
  assert.equal(fs.readFileSync(file, "utf8"), before);
});

test("auto: each config has its own copy of the default ranges", () => {
  const one = defaultConfig(TOKEN);
  const two = defaultConfig(TOKEN);
  const first = one.auto.windows[0];
  assert.ok(first !== undefined);
  first.amountUsd = 999;
  first.end = "06:00";
  one.auto.windows.push({ start: "07:00", end: "08:00", amountUsd: 100, budgetUsd: 100 });
  assert.deepEqual(AUTO_DEFAULTS.windows, [{ start: "04:00", end: "05:00", amountUsd: 400, budgetUsd: 2000 }]);
  assert.deepEqual(two.auto.windows, AUTO_DEFAULTS.windows);
  // A config.json without windows also gets a copy of its own.
  const loaded = validateConfig(withChange((c) => delete c.auto));
  loaded.auto.windows[0]!.budgetUsd = 1;
  assert.equal(AUTO_DEFAULTS.windows[0]?.budgetUsd, 2000);
});

test("auto: each of its keys may be there without the others", () => {
  const values: Partial<AutoConfig> = {
    windows: [
      { start: "04:15", end: "05:00", amountUsd: 250, budgetUsd: 1000 },
      { start: "09:30", end: "10:30", amountUsd: 600, budgetUsd: 1800 },
    ],
    maxWaiting: 3,
    maxOrdersPerDay: 12,
    cashUsd: 1500,
    checkCash: true,
    entryStopPct: 4,
    entryStopLimitPct: 0.5,
    entryValidSec: 120,
    entryUnfilledSec: 15,
    entryFrom: "high",
    entryOverHighPct: 0.5,
    maxTriggerGapPct: 5,
    takeProfitPct: 15,
    stopPct: 8,
    stopLimitOffsetPct: 2,
    takeProfitPortion: 1,
    stopToEntryAtPct: 0,
    trailPct: 35,
    trailSteps: [
      { fromPct: 10, trailPct: 15 },
      { fromPct: 30, trailPct: 20 },
    ],
    // (the switch on needs takeProfitPortion 1 beside it: its own test, below)
    runOverBand: false,
    runStopPct: 12,
    runCeilingPct: 150,
    runBandMinutes: 2,
    earlyCut: "watch",
    earlyCutUnderPct: 4,
    earlyCutUpPct: 5,
    maxAlertAgeSec: 30,
    minPrice: 1.25,
    minRanPct: 12,
    minRvol1: 12000,
    maxBandWidthPct: 9.6,
    needCloseOverBand: true,
    maxSpreadPct: 5,
    logQuotes: true,
    saveCandles: true,
    saveFineCandles: true,
    popCandleMinutes: 3,
    // the delta entry watch is switched on only beside a popCandleMinutes that names another candle (its own test, below)
    deltaEntryWatch: false,
    deltaEntryCutPct: 25,
    deltaEntryWaitMin: 10,
    deltaWatch: true,
    backWatch: true,
    backMaxCandles: 6,
    backMaxBandWidthPct: 0,
    backLimitPct: 1,
    backTakeProfitPct: 10,
    backStopPct: 4,
    backBuy: true,
    backValidSec: 30,
    backMaxChasePct: 4.5,
    backNeedGreenPop: true,
    backAnyPop: true,
    backNeedClose: true,
    backExit: "pop",
    backPerTicker: 3,
    backTrailSteps: [
      { fromPct: 10, trailPct: 15 },
      { fromPct: 30, trailPct: 20 },
    ],
    paperOnly: false,
    tpGraceMs: 500,
    stopGraceMs: 0,
    resellMs: 1000,
  };
  assert.deepEqual(Object.keys(values).sort(), Object.keys(AUTO_RULE).sort());
  for (const [key, value] of Object.entries(values)) {
    const config = validateConfig(withChange((c) => (c.auto = { [key]: value })));
    assert.deepEqual(config.auto, { ...AUTO_RULE, [key]: value }, key);
  }
  // All of them at once.
  assert.deepEqual(validateConfig(withChange((c) => (c.auto = values))).auto, values);
});

test("auto: an unknown key is a typo and refused; the section must be an object", () => {
  assertRefused(withChange((c) => (c.auto = { windowStrat: "04:00" })), /^auto\.windowStrat is not a known setting$/);
  assertRefused(withChange((c) => (c.auto = { mode: "on" })), /^auto\.mode is not a known setting$/);
  assertRefused(withChange((c) => (c.auto = { ...AUTO_RULE, amountUSD: 400 })), /^auto\.amountUSD is not a known setting$/);
  assertRefused(withChange((c) => (c.auto = "on")), /^auto must be an object$/);
  assertRefused(withChange((c) => (c.auto = null)), /^auto must be an object$/);
  assertRefused(withChange((c) => (c.auto = [])), /^auto must be an object$/);
  // Its keys belong in it, not at the top or in `order`.
  assertRefused(withChange((c) => (c.windows = [])), /^windows is not a known setting$/);
  assertRefused(withChange((c) => (c.order.maxWaiting = 5)), /^order\.maxWaiting is not a known setting$/);
});

test("auto: the settings the ranges replaced are refused as unknown, each one", () => {
  const old: Array<[string, unknown]> = [
    ["windowStart", "04:00"],
    ["windowEnd", "05:00"],
    ["amountUsd", 400],
    ["budgetUsd", 2000],
    ["maxTrades", 5],
  ];
  for (const [key, value] of old) {
    assertRefused(withChange((c) => (c.auto = { [key]: value })), new RegExp(`^auto\\.${key} is not a known setting$`));
    // Also beside the new ones.
    assertRefused(withChange((c) => (c.auto = { ...JSON.parse(JSON.stringify(AUTO_RULE)), [key]: value })), new RegExp(`^auto\\.${key} is not a known setting$`));
  }
});

test("auto: its numbers, times and switch are checked", () => {
  const refused: Array<[Partial<Record<keyof AutoConfig, unknown>>, RegExp]> = [
    [{ maxWaiting: 0 }, /^auto\.maxWaiting must be at least 1$/],
    [{ maxWaiting: 51 }, /^auto\.maxWaiting must be at most 50$/],
    [{ maxWaiting: 2.5 }, /^auto\.maxWaiting must be a whole number$/],
    [{ maxWaiting: "5" }, /^auto\.maxWaiting must be a number$/],
    [{ maxOrdersPerDay: 0 }, /^auto\.maxOrdersPerDay must be at least 1$/],
    [{ maxOrdersPerDay: 501 }, /^auto\.maxOrdersPerDay must be at most 500$/],
    [{ maxOrdersPerDay: 60.5 }, /^auto\.maxOrdersPerDay must be a whole number$/],
    [{ entryStopPct: 0 }, /^auto\.entryStopPct must be above 0$/],
    [{ entryStopPct: 50.5 }, /^auto\.entryStopPct must be at most 50$/],
    [{ entryStopLimitPct: 0.05 }, /^auto\.entryStopLimitPct must be at least 0\.1$/],
    [{ entryStopLimitPct: 21 }, /^auto\.entryStopLimitPct must be at most 20$/],
    [{ entryValidSec: 9 }, /^auto\.entryValidSec must be at least 10$/],
    [{ entryValidSec: 3601 }, /^auto\.entryValidSec must be at most 3600$/],
    [{ entryValidSec: 30.5 }, /^auto\.entryValidSec must be a whole number$/],
    [{ entryUnfilledSec: -1 }, /^auto\.entryUnfilledSec must be at least 0$/],
    [{ entryUnfilledSec: 1 }, /^auto\.entryUnfilledSec must be 0 \(off\) or at least 2/],
    [{ entryUnfilledSec: 601 }, /^auto\.entryUnfilledSec must be at most 600$/],
    [{ entryUnfilledSec: 2.5 }, /^auto\.entryUnfilledSec must be a whole number$/],
    [{ takeProfitPct: 0 }, /^auto\.takeProfitPct must be above 0$/],
    [{ stopPct: 0 }, /^auto\.stopPct must be above 0$/],
    [{ stopPct: 100 }, /^auto\.stopPct must be below 100$/],
    [{ stopLimitOffsetPct: -1 }, /^auto\.stopLimitOffsetPct must be at least 0$/],
    [{ stopLimitOffsetPct: 100 }, /^auto\.stopLimitOffsetPct must be below 100$/],
    [{ maxAlertAgeSec: 4 }, /^auto\.maxAlertAgeSec must be at least 5$/],
    [{ maxAlertAgeSec: 601 }, /^auto\.maxAlertAgeSec must be at most 600$/],
    [{ minPrice: -0.01 }, /^auto\.minPrice must be at least 0$/],
    [{ minPrice: "0.5" }, /^auto\.minPrice must be a number$/],
    [{ minRanPct: -1 }, /^auto\.minRanPct must be at least 0$/],
    [{ minRanPct: 1001 }, /^auto\.minRanPct must be at most 1000$/],
    [{ minRanPct: "12" }, /^auto\.minRanPct must be a number$/],
    [{ minRvol1: -1 }, /^auto\.minRvol1 must be at least 0$/],
    [{ minRvol1: "12000" }, /^auto\.minRvol1 must be a number$/],
    [{ maxBandWidthPct: -0.1 }, /^auto\.maxBandWidthPct must be at least 0$/],
    [{ maxBandWidthPct: 1001 }, /^auto\.maxBandWidthPct must be at most 1000$/],
    [{ maxBandWidthPct: "9.6" }, /^auto\.maxBandWidthPct must be a number$/],
    [{ needCloseOverBand: "true" }, /^auto\.needCloseOverBand must be true or false$/],
    [{ needCloseOverBand: 1 }, /^auto\.needCloseOverBand must be true or false$/],
    [{ logQuotes: "true" }, /^auto\.logQuotes must be true or false$/],
    [{ saveCandles: 1 }, /^auto\.saveCandles must be true or false$/],
    [{ backWatch: "watch" }, /^auto\.backWatch must be true or false$/],
    [{ backMaxCandles: 0 }, /^auto\.backMaxCandles must be at least 1$/],
    [{ backMaxCandles: 2.5 }, /^auto\.backMaxCandles must be a whole number$/],
    [{ backMaxBandWidthPct: -1 }, /^auto\.backMaxBandWidthPct must be at least 0$/],
    [{ backLimitPct: 5.5 }, /^auto\.backLimitPct must be at most 5$/],
    [{ backLimitPct: -0.1 }, /^auto\.backLimitPct must be at least 0$/],
    [{ backTakeProfitPct: 0 }, /^auto\.backTakeProfitPct must be at least 0\.5$/],
    [{ backStopPct: 51 }, /^auto\.backStopPct must be at most 50$/],
    [{ backBuy: "on" }, /^auto\.backBuy must be true or false$/],
    [{ backValidSec: 9 }, /^auto\.backValidSec must be at least 10$/],
    [{ backValidSec: 3601 }, /^auto\.backValidSec must be at most 3600$/],
    [{ backValidSec: 60.5 }, /^auto\.backValidSec must be a whole number$/],
    [{ backMaxChasePct: -1 }, /^auto\.backMaxChasePct must be at least 0$/],
    [{ backMaxChasePct: 51 }, /^auto\.backMaxChasePct must be at most 50$/],
    [{ backNeedGreenPop: 1 }, /^auto\.backNeedGreenPop must be true or false$/],
    [{ paperOnly: "false" }, /^auto\.paperOnly must be true or false$/],
    [{ paperOnly: 0 }, /^auto\.paperOnly must be true or false$/],
    [{ tpGraceMs: -1 }, /^auto\.tpGraceMs must be at least 0$/],
    [{ tpGraceMs: 60_001 }, /^auto\.tpGraceMs must be at most 60000$/],
    [{ stopGraceMs: 1.5 }, /^auto\.stopGraceMs must be a whole number$/],
    [{ resellMs: 999 }, /^auto\.resellMs must be at least 1000$/],
    [{ resellMs: 60_001 }, /^auto\.resellMs must be at most 60000$/],
  ];
  for (const [change, problem] of refused) assertRefused(withChange((c) => (c.auto = change)), problem);

  // The edges are allowed.
  const allowed: Array<Partial<AutoConfig>> = [
    { windows: [{ start: "00:00", end: "23:59", amountUsd: 400, budgetUsd: 400 }] },
    { maxWaiting: 1 },
    { maxWaiting: 50 },
    { maxOrdersPerDay: 1 },
    { maxOrdersPerDay: 500 },
    { entryStopPct: 50 },
    { entryStopLimitPct: 0.1 },
    { entryStopLimitPct: 20 },
    { entryValidSec: 10 },
    { entryValidSec: 3600 },
    { stopLimitOffsetPct: 0 },
    { maxAlertAgeSec: 5 },
    { maxAlertAgeSec: 600 },
    // 0 = no floor
    { minPrice: 0 },
    // 0 = the rule is off
    { minRanPct: 0, minRvol1: 0 },
    { minRanPct: 12.5, minRvol1: 12000 },
    { maxBandWidthPct: 0, needCloseOverBand: false },
    { maxBandWidthPct: 9.6, needCloseOverBand: true },
    { maxBandWidthPct: 1000 },
    { minRanPct: 1000 },
    { tpGraceMs: 0, stopGraceMs: 0 },
    { tpGraceMs: 60_000, stopGraceMs: 60_000 },
    { resellMs: 1000 },
    { resellMs: 60_000 },
  ];
  for (const change of allowed) assert.deepEqual(problemsOf(withChange((c) => (c.auto = change))), [], JSON.stringify(change));
});

/** A range as config.json holds it, with a change. */
function range(change: Record<string, unknown> = {}): Record<string, unknown> {
  return { start: "04:00", end: "05:00", amountUsd: 400, budgetUsd: 2000, ...change };
}

test("auto.windows: a list of 1 to 8 ranges", () => {
  const listProblem = /^auto\.windows must be a list of 1 to 8 ranges, each \{ "start", "end", "amountUsd", "budgetUsd" \}$/;
  assertRefused(withChange((c) => (c.auto = { windows: [] })), listProblem);
  const nine = Array.from({ length: 9 }, (_, i) => range({ start: `0${i}:00`, end: `0${i}:30` }));
  assertRefused(withChange((c) => (c.auto = { windows: nine })), listProblem);
  assertRefused(withChange((c) => (c.auto = { windows: range() })), listProblem);
  assertRefused(withChange((c) => (c.auto = { windows: "04:00-05:00" })), listProblem);
  assertRefused(withChange((c) => (c.auto = { windows: null })), listProblem);
  const eight = nine.slice(0, 8);
  assert.deepEqual(problemsOf(withChange((c) => (c.auto = { windows: eight }))), []);
  assert.equal(validateConfig(withChange((c) => (c.auto = { windows: eight }))).auto.windows.length, 8);
  // Kept in the order config.json has them.
  const twoWays = [range({ start: "09:30", end: "10:00" }), range()];
  assert.deepEqual(
    validateConfig(withChange((c) => (c.auto = { windows: twoWays }))).auto.windows.map((window) => window.start),
    ["09:30", "04:00"],
  );
});

test("auto.windows: each range has its four settings, and no other", () => {
  for (const key of ["start", "end", "amountUsd", "budgetUsd"]) {
    const partial = range();
    delete partial[key];
    assertRefused(withChange((c) => (c.auto = { windows: [partial] })), new RegExp(`^auto\\.windows\\[0\\]\\.${key} is missing$`));
  }
  assertRefused(withChange((c) => (c.auto = { windows: [range(), range({ start: "06:00", end: "07:00", amount: 5 })] })), /^auto\.windows\[1\]\.amount is not a known setting$/);
  assertRefused(withChange((c) => (c.auto = { windows: [range({ maxTrades: 5 })] })), /^auto\.windows\[0\]\.maxTrades is not a known setting$/);
  assertRefused(withChange((c) => (c.auto = { windows: [range(), "06:00-07:00"] })), /^auto\.windows\[1\] must be an object$/);
  assertRefused(withChange((c) => (c.auto = { windows: [null] })), /^auto\.windows\[0\] must be an object$/);
});

test("auto.windows: times, amounts and budgets are checked range by range", () => {
  const refused: Array<[Record<string, unknown>, RegExp]> = [
    [{ start: "4:00" }, /^auto\.windows\[0\]\.start must be a New York time of day as "HH:MM"$/],
    [{ start: 400 }, /^auto\.windows\[0\]\.start must be a New York time of day as "HH:MM"$/],
    [{ end: "24:00" }, /^auto\.windows\[0\]\.end must be a New York time of day as "HH:MM"$/],
    [{ end: "05:60" }, /^auto\.windows\[0\]\.end must be a New York time/],
    [{ start: "05:00", end: "04:00" }, /^auto\.windows\[0\]\.start \(05:00\) must be before its end \(04:00\)/],
    [{ start: "04:00", end: "04:00" }, /^auto\.windows\[0\]\.start \(04:00\) must be before its end \(04:00\)/],
    // A range across midnight is not one New York day's.
    [{ start: "23:30", end: "00:30" }, /^auto\.windows\[0\]\.start \(23:30\) must be before its end \(00:30\)/],
    [{ amountUsd: 0 }, /^auto\.windows\[0\]\.amountUsd must be above 0$/],
    [{ amountUsd: "400" }, /^auto\.windows\[0\]\.amountUsd must be a number$/],
    [{ budgetUsd: 0 }, /^auto\.windows\[0\]\.budgetUsd must be above 0$/],
    [{ budgetUsd: 399 }, /^auto\.windows\[0\]\.budgetUsd \(399\) is under its amountUsd \(400\)/],
    [{ amountUsd: 2500 }, /^auto\.windows\[0\]\.budgetUsd \(2000\) is under its amountUsd \(2500\)/],
  ];
  for (const [change, problem] of refused) assertRefused(withChange((c) => (c.auto = { windows: [range(change)] })), problem);
  // The second range is named as the second.
  assertRefused(withChange((c) => (c.auto = { windows: [range(), range({ start: "07:00", end: "08:00", budgetUsd: 100 })] })), /^auto\.windows\[1\]\.budgetUsd \(100\) is under its amountUsd \(400\)/);
  // A budget of one buy, and the whole day, are allowed.
  assert.deepEqual(problemsOf(withChange((c) => (c.auto = { windows: [range({ budgetUsd: 400 })] }))), []);
  assert.deepEqual(problemsOf(withChange((c) => (c.auto = { windows: [range({ start: "00:00", end: "23:59" })] }))), []);
});

test("auto.windows: two ranges may touch, never overlap, in whatever order they are written", () => {
  const ok = (windows: Array<Record<string, unknown>>): void => assert.deepEqual(problemsOf(withChange((c) => (c.auto = { windows }))), [], JSON.stringify(windows));
  const overlap = (windows: Array<Record<string, unknown>>, problem: RegExp): void => assertRefused(withChange((c) => (c.auto = { windows })), problem);
  // Touching: one ends where the next starts.
  ok([range(), range({ start: "05:00", end: "06:00" })]);
  ok([range({ start: "05:00", end: "06:00" }), range()]);
  ok([range(), range({ start: "09:30", end: "11:00", amountUsd: 600, budgetUsd: 1200 }), range({ start: "05:00", end: "05:30" })]);
  // Overlapping, and every way of it.
  overlap([range(), range({ start: "04:30", end: "05:30" })], /^auto\.windows\[0\] and auto\.windows\[1\] overlap: an alert must belong to one range$/);
  overlap([range({ start: "07:00", end: "08:00" }), range({ start: "04:00", end: "07:01" })], /^auto\.windows\[1\] and auto\.windows\[0\] overlap/);
  overlap([range(), range({ start: "04:00", end: "04:30" })], /overlap/); // the same start
  overlap([range({ start: "04:00", end: "06:00" }), range({ start: "04:30", end: "04:45" })], /overlap/); // one inside the other
  overlap([range(), range()], /overlap/); // the same range twice
  // A third range overlapping only the first is found too.
  overlap(
    [range({ start: "04:00", end: "06:00" }), range({ start: "06:00", end: "07:00" }), range({ start: "05:00", end: "05:30" })],
    /overlap/,
  );
});

test("windowTrades: the buys that may fill in a range a day, floor(budgetUsd / amountUsd)", () => {
  const trades = (budgetUsd: number, amountUsd: number): number => windowTrades({ start: "04:00", end: "05:00", amountUsd, budgetUsd });
  assert.equal(windowTrades(AUTO_RULE.windows[0]!), 5);
  assert.equal(trades(2000, 400), 5);
  assert.equal(trades(1999, 400), 4);
  assert.equal(trades(400, 400), 1);
  assert.equal(trades(1000, 300), 3);
  assert.equal(trades(0.3, 0.1), 3); // 0.3 / 0.1 is 2.9999999999999996
  assert.equal(trades(1800, 600), 3);
});

test("auto: a range's amountUsd above limits.maxNotionalUsd is not a config error (the buy is refused when tried)", () => {
  const config = validateConfig(
    withChange((c) => {
      c.auto = { windows: [range({ amountUsd: 1500, budgetUsd: 3000 })] };
      c.limits.maxNotionalUsd = 1000;
    }),
  );
  assert.deepEqual([config.auto.windows[0]?.amountUsd, config.limits.maxNotionalUsd], [1500, 1000]);
  // Unlike order.amountUsd, which is.
  assertRefused(withChange((c) => (c.order.amountUsd = 1500)), /order\.amountUsd \(1500\) is above limits\.maxNotionalUsd/);
});

test("auto: cashUsd is 0 (off) or at least the largest range's amountUsd; checkCash is a switch", () => {
  const config = validateConfig(withChange((c) => (c.auto = { windows: [range({ amountUsd: 300, budgetUsd: 1500 })], cashUsd: 1500, checkCash: true })));
  assert.deepEqual([config.auto.cashUsd, config.auto.checkCash], [1500, true]);
  assertRefused(
    withChange((c) => (c.auto = { windows: [range({ amountUsd: 300, budgetUsd: 1500 }), range({ start: "09:30", end: "16:00", amountUsd: 400, budgetUsd: 2000 })], cashUsd: 350 })),
    /^auto\.cashUsd \(350\) is under a range's amountUsd \(400\): no buy of that range would fit; 0 turns it off$/,
  );
  assertRefused(withChange((c) => (c.auto = { cashUsd: -1 })), /auto\.cashUsd/);
  assertRefused(withChange((c) => (c.auto = { checkCash: "yes" })), /auto\.checkCash/);
});

test("minutesOfDay: HH:MM as minutes after midnight, else null", () => {
  assert.equal(minutesOfDay("00:00"), 0);
  assert.equal(minutesOfDay("04:00"), 240);
  assert.equal(minutesOfDay("05:00"), 300);
  assert.equal(minutesOfDay("23:59"), 1439);
  for (const text of ["4:00", "24:00", "04:60", "04:00:00", " 04:00", "0400", "", "ab:cd"]) assert.equal(minutesOfDay(text), null, text);
});

test("auto: the exit's settings: takeProfitPortion 0.1 to 1, stopToEntryAtPct 0 to 1000, trailPct 0 or 5 to 90", () => {
  const refused: Array<[Partial<Record<keyof AutoConfig, unknown>>, RegExp]> = [
    [{ takeProfitPortion: 0.09 }, /^auto\.takeProfitPortion must be at least 0\.1$/],
    [{ takeProfitPortion: 0 }, /^auto\.takeProfitPortion must be at least 0\.1$/],
    [{ takeProfitPortion: 1.01 }, /^auto\.takeProfitPortion must be at most 1$/],
    [{ takeProfitPortion: "0.5" }, /^auto\.takeProfitPortion must be a number$/],
    [{ stopToEntryAtPct: -1 }, /^auto\.stopToEntryAtPct must be at least 0$/],
    [{ stopToEntryAtPct: 1000.5 }, /^auto\.stopToEntryAtPct must be at most 1000$/],
    [{ stopToEntryAtPct: null }, /^auto\.stopToEntryAtPct must be a number$/],
    [{ trailPct: 4.99 }, /^auto\.trailPct must be 0 \(no trailing\) or at least 5$/],
    [{ trailPct: 1 }, /^auto\.trailPct must be 0 \(no trailing\) or at least 5$/],
    [{ trailPct: -1 }, /^auto\.trailPct must be at least 0$/],
    [{ trailPct: 90.5 }, /^auto\.trailPct must be at most 90$/],
    [{ trailPct: "20" }, /^auto\.trailPct must be a number$/],
  ];
  for (const [change, problem] of refused) assertRefused(withChange((c) => (c.auto = change)), problem);
  // The trail's one problem is said once, not beside a bound it does not break.
  assert.deepEqual(problemsOf(withChange((c) => (c.auto = { trailPct: 4.99 }))), ["auto.trailPct must be 0 (no trailing) or at least 5"]);

  const allowed: Array<Partial<AutoConfig>> = [
    { takeProfitPortion: 0.1 },
    { takeProfitPortion: 0.33 },
    { takeProfitPortion: 1 },
    { stopToEntryAtPct: 0 },
    { stopToEntryAtPct: 1000 },
    { trailPct: 0 },
    { trailPct: 5 },
    { trailPct: 90 },
  ];
  for (const change of allowed) {
    assert.deepEqual(problemsOf(withChange((c) => (c.auto = change))), [], JSON.stringify(change));
    assert.deepEqual(validateConfig(withChange((c) => (c.auto = change))).auto, { ...AUTO_RULE, ...change });
  }
});

test("auto.runOverBand: a switch that needs the take-profit for all the shares, its stop under the take-profit and its far price over it", () => {
  const plain = { takeProfitPortion: 1, stopToEntryAtPct: 0 };
  const on = validateConfig(withChange((c) => (c.auto = { ...plain, runOverBand: true }))).auto;
  assert.deepEqual([on.runOverBand, on.runStopPct, on.runCeilingPct], [true, 10, 100]);
  const own = validateConfig(withChange((c) => (c.auto = { ...plain, runOverBand: true, runStopPct: 15, runCeilingPct: 60 }))).auto;
  assert.deepEqual([own.runStopPct, own.runCeilingPct], [15, 60]);
  // Off, its two numbers are only read.
  assert.deepEqual(problemsOf(withChange((c) => (c.auto = { runStopPct: 25, runCeilingPct: 15 }))), []);

  const refused: Array<[Record<string, unknown>, RegExp]> = [
    [{ runOverBand: true }, /^auto\.runOverBand needs auto\.takeProfitPortion 1: the take-profit it leaves open must be for all the shares$/],
    [{ ...plain, runOverBand: "yes" }, /^auto\.runOverBand must be true or false$/],
    [{ ...plain, runOverBand: true, runStopPct: 20 }, /^auto\.runStopPct \(20\) must be under auto\.takeProfitPct \(20\)/],
    [{ ...plain, runOverBand: true, runCeilingPct: 20 }, /^auto\.runCeilingPct \(20\) must be over auto\.takeProfitPct \(20\)/],
    [{ ...plain, runOverBand: true, takeProfitPct: 8 }, /^auto\.runStopPct \(10\) must be under auto\.takeProfitPct \(8\)/],
    [{ runStopPct: -1 }, /^auto\.runStopPct must be at least 0$/],
    [{ runCeilingPct: 0 }, /^auto\.runCeilingPct must be above 0$/],
    [{ runBandMinutes: 4 }, /^auto\.runBandMinutes must be one of 2, 3, 5$/],
    [{ runBandMinutes: 1 }, /^auto\.runBandMinutes must be at least 2$/],
    [{ runBandMinutes: 10 }, /^auto\.runBandMinutes must be at most 5$/],
    [{ runBandMinutes: 2.5 }, /^auto\.runBandMinutes must be a whole number$/],
  ];
  // The band's candles: 3 minutes unless set; 2 and 5 are the others.
  assert.equal(validateConfig(withChange(() => undefined)).auto.runBandMinutes, 3);
  for (const minutes of [2, 3, 5]) assert.equal(validateConfig(withChange((c) => (c.auto = { runBandMinutes: minutes }))).auto.runBandMinutes, minutes);
  for (const [change, problem] of refused) assertRefused(withChange((c) => (c.auto = change)), problem);
});

test("auto.earlyCut: off, watch or sell; its close under the stop's distance and its 'worked' under the take-profit's", () => {
  const off = validateConfig(withChange(() => undefined)).auto;
  assert.deepEqual([off.earlyCut, off.earlyCutUnderPct, off.earlyCutUpPct], ["off", 3, 3]);
  const sell = validateConfig(withChange((c) => (c.auto = { earlyCut: "sell", earlyCutUnderPct: 4, earlyCutUpPct: 5 }))).auto;
  assert.deepEqual([sell.earlyCut, sell.earlyCutUnderPct, sell.earlyCutUpPct], ["sell", 4, 5]);
  assert.equal(validateConfig(withChange((c) => (c.auto = { earlyCut: "watch" }))).auto.earlyCut, "watch");
  // While it is off its two numbers are held against nothing.
  assert.deepEqual(problemsOf(withChange((c) => (c.auto = { earlyCutUnderPct: 50, earlyCutUpPct: 50 }))), []);

  const bad: Array<[Record<string, unknown>, RegExp]> = [
    [{ earlyCut: true }, /^auto\.earlyCut must be "off", "watch" or "sell"$/],
    [{ earlyCut: "on" }, /^auto\.earlyCut must be "off", "watch" or "sell"$/],
    [{ earlyCut: "sell", earlyCutUnderPct: 10 }, /^auto\.earlyCutUnderPct \(10\) must be under auto\.stopPct \(10\)/],
    [{ earlyCut: "watch", earlyCutUpPct: 20 }, /^auto\.earlyCutUpPct \(20\) must be under auto\.takeProfitPct \(20\)/],
    [{ earlyCutUnderPct: 0 }, /^auto\.earlyCutUnderPct must be above 0$/],
    [{ earlyCutUpPct: 0 }, /^auto\.earlyCutUpPct must be above 0$/],
  ];
  for (const [change, problem] of bad) assertRefused(withChange((c) => (c.auto = change)), problem);
});

test("auto: trailSteps: up to 5 steps, each { fromPct 0–1000, trailPct 5–90 }, their gains rising (none: trailPct alone); trailPctAt picks the step reached", () => {
  const steps = [
    { fromPct: 10, trailPct: 15 },
    { fromPct: 30, trailPct: 20 },
  ];
  assert.deepEqual(validateConfig(withChange((c) => (c.auto = { trailSteps: steps }))).auto.trailSteps, steps);
  assert.deepEqual(validateConfig(withChange((c) => (c.auto = { trailSteps: [] }))).auto.trailSteps, []);
  const refused: Array<[unknown, RegExp]> = [
    ["15", /^auto\.trailSteps must be a list of up to 5 steps, each \{ "fromPct", "trailPct" \}$/],
    [Array.from({ length: 6 }, (_, i) => ({ fromPct: i * 10, trailPct: 10 })), /^auto\.trailSteps must be a list of up to 5 steps/],
    [[{ fromPct: 10 }], /^auto\.trailSteps\[0\]\.trailPct is missing$/],
    [[{ fromPct: 10, trailPct: 4 }], /^auto\.trailSteps\[0\]\.trailPct must be at least 5$/],
    [[{ fromPct: -1, trailPct: 10 }], /^auto\.trailSteps\[0\]\.fromPct must be at least 0$/],
    [[{ fromPct: 30, trailPct: 20 }, { fromPct: 10, trailPct: 15 }], /^auto\.trailSteps\[1\]\.fromPct \(10\) must be above the step before it \(30\)$/],
    [[{ fromPct: 10, trailPct: 15, at: 1 }], /^auto\.trailSteps\[0\]\.at is not a known setting$/],
  ];
  for (const [value, message] of refused) assertRefused(withChange((c) => (c.auto = { trailSteps: value })), message);

  const auto = { trailPct: 20, trailSteps: steps };
  assert.deepEqual([5, 9.99, 10, 29.9, 30, 140].map((gain) => trailPctAt(auto, gain)), [0, 0, 15, 15, 20, 20]);
  assert.deepEqual([0, 50].map((gain) => trailPctAt({ trailPct: 20, trailSteps: [] }, gain)), [20, 20]);
});

test("auto.backTrailSteps: the BKs' own trail; without it a BK trails as a POP; read and checked as trailSteps is", () => {
  const auto = {
    trailPct: 20,
    trailSteps: [{ fromPct: 10, trailPct: 15 }, { fromPct: 50, trailPct: 10 }],
    backTrailSteps: [{ fromPct: 10, trailPct: 15 }, { fromPct: 30, trailPct: 20 }],
  };
  // a POP's: 15% from +10%, 10% from +50%; a BK's: 15% from +10%, 20% from +30%
  assert.deepEqual([5, 10, 30, 49, 50, 90].map((g) => trailPctFor(auto, false, g)), [0, 15, 15, 15, 10, 10]);
  assert.deepEqual([5, 10, 30, 49, 50, 90].map((g) => trailPctFor(auto, true, g)), [0, 15, 20, 20, 20, 20]);
  // no BK steps: the BK trails as a POP does
  assert.deepEqual([10, 60].map((g) => trailPctFor({ ...auto, backTrailSteps: [] }, true, g)), [15, 10]);
  const read = (backTrailSteps: unknown) => {
    try {
      return validateConfig(withChange((c) => (c.auto = { backTrailSteps }))).auto.backTrailSteps;
    } catch {
      return problemsOf(withChange((c) => (c.auto = { backTrailSteps }))).join(" | ");
    }
  };
  assert.deepEqual(read([{ fromPct: 10, trailPct: 15 }, { fromPct: 30, trailPct: 20 }]), [{ fromPct: 10, trailPct: 15 }, { fromPct: 30, trailPct: 20 }]);
  assert.deepEqual(read([]), []);
  assert.match(String(read([{ fromPct: 30, trailPct: 15 }, { fromPct: 10, trailPct: 20 }])), /auto\.backTrailSteps\[1\]\.fromPct \(10\) must be above the step before it \(30\)/);
  assert.match(String(read("15")), /auto\.backTrailSteps must be a list of up to 5 steps/);
  assert.match(String(read([{ fromPct: 10, trailPct: 2 }])), /auto\.backTrailSteps\[0\]\.trailPct/);
});

test("auto.popCandleMinutes: defaults to 0 (every candle) and takes whole minutes from 0 to 240", () => {
  assert.equal(validateConfig(withChange(() => undefined)).auto.popCandleMinutes, 0);
  assert.equal(validateConfig(withChange((c) => (c.auto = { popCandleMinutes: 3 }))).auto.popCandleMinutes, 3);
  assert.match(problemsOf(withChange((c) => (c.auto = { popCandleMinutes: -1 }))).join(" | "), /auto\.popCandleMinutes must be at least 0/);
  assert.match(problemsOf(withChange((c) => (c.auto = { popCandleMinutes: 241 }))).join(" | "), /auto\.popCandleMinutes must be at most 240/);
  assert.match(problemsOf(withChange((c) => (c.auto = { popCandleMinutes: 1.5 }))).join(" | "), /auto\.popCandleMinutes/);
  assert.match(problemsOf(withChange((c) => (c.auto = { popCandleMinutes: "3" }))).join(" | "), /auto\.popCandleMinutes/);
});

test("auto.deltaEntryWatch: off by default; on beside any candle the automation reads, the 1-minute one too; its numbers are checked", () => {
  const auto = validateConfig(withChange(() => undefined)).auto;
  assert.deepEqual([auto.deltaEntryWatch, auto.deltaEntryCutPct, auto.deltaEntryWaitMin], [false, 20, 15]);
  const on = validateConfig(withChange((c) => (c.auto = { popCandleMinutes: 3, deltaEntryWatch: true }))).auto;
  assert.deepEqual([on.deltaEntryWatch, on.popCandleMinutes], [true, 3]);
  // 2026-12-12: the plan may read the 1-minute alert (or every candle) beside the watch, which is told of its yellow POPs too
  for (const minutes of [0, 1]) {
    const beside = validateConfig(withChange((c) => (c.auto = { popCandleMinutes: minutes, deltaEntryWatch: true }))).auto;
    assert.deepEqual([beside.deltaEntryWatch, beside.popCandleMinutes], [true, minutes]);
  }
  assert.match(problemsOf(withChange((c) => (c.auto = { deltaEntryWatch: "yes" }))).join(" | "), /auto\.deltaEntryWatch/);
  // the candle it judges is not a setting: the watch is built for the 1-minute one
  assertRefused(withChange((c) => (c.auto = { deltaEntryCandleMinutes: 1 })), /^auto\.deltaEntryCandleMinutes is not a known setting$/);
  assert.match(problemsOf(withChange((c) => (c.auto = { deltaEntryCutPct: 101 }))).join(" | "), /auto\.deltaEntryCutPct must be at most 100/);
  assert.match(problemsOf(withChange((c) => (c.auto = { deltaEntryWaitMin: 0 }))).join(" | "), /auto\.deltaEntryWaitMin must be at least 1/);
  assert.match(problemsOf(withChange((c) => (c.auto = { deltaEntryWaitMin: 61 }))).join(" | "), /auto\.deltaEntryWaitMin must be at most 60/);
});

test("auto.maxTriggerGapPct: defaults to 0 (off) and validates 0..100", () => {
  assert.equal(validateConfig(withChange(() => undefined)).auto.maxTriggerGapPct, 0);
  assert.equal(validateConfig(withChange((c) => (c.auto = { maxTriggerGapPct: 5 }))).auto.maxTriggerGapPct, 5);
  assert.match(problemsOf(withChange((c) => (c.auto = { maxTriggerGapPct: -1 }))).join(" | "), /auto\.maxTriggerGapPct must be at least 0/);
  assert.match(problemsOf(withChange((c) => (c.auto = { maxTriggerGapPct: 101 }))).join(" | "), /auto\.maxTriggerGapPct must be at most 100/);
});
