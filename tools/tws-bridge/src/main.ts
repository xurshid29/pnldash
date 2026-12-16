import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AutoTrader } from "./auto.js";
import { CandleSaver } from "./candles.js";
import { DeltaEntryWatch } from "./delta-entry.js";
import { DeltaWatch } from "./delta-watch.js";
import { EntryGuard } from "./entry-guard.js";
import { FineCandleSaver } from "./fine-candles.js";
import { Bridge } from "./bridge.js";
import { ConfigError, loadOrCreateConfig, minutesOfDay, persistHalted, windowTrades } from "./config.js";
import type { Config } from "./config.js";
import { errorMessage } from "./errors.js";
import { AlertFeed } from "./feed.js";
import { createIbApi } from "./ib.js";
import { FileJournal } from "./journal.js";
import { TwsLink } from "./link.js";
import { formatUsd } from "./order.js";
import { createBridgeServer, listenOnLoopback } from "./server.js";
import { loadState, saveState } from "./state.js";
import { nyDate, nyInstant, systemClock } from "./time.js";
import { ExitWatch } from "./watch.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const configFile = path.join(root, "config.json");
/** What the bridge was told at run time: the automation's switch, and where its alerts come from. Written by the bridge alone. */
const stateFile = path.join(root, "state.json");
const logsDir = path.join(root, "logs");

function say(message: string): void {
  console.log(`${new Date().toTimeString().slice(0, 8)}  ${message}`);
}

function readVersion(): string {
  try {
    const pkg: unknown = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    if (typeof pkg === "object" && pkg !== null && "version" in pkg && typeof pkg.version === "string") return pkg.version;
  } catch {
    // Fall through.
  }
  return "0.0.0";
}

function loadConfig(): Config | null {
  try {
    const { config, created } = loadOrCreateConfig(configFile);
    if (created) {
      console.log(`Created ${configFile} from the defaults (readable by you only).`);
      console.log('The dashboard needs the value of its "token" field; it is not printed here.');
    } else if (process.platform !== "win32" && (fs.statSync(configFile).mode & 0o077) !== 0) {
      console.log(`Note: ${configFile} is readable by other users of this Mac; \`chmod 600\` it (it holds the token).`);
    }
    return config;
  } catch (err) {
    console.error(err instanceof ConfigError ? err.message : `Cannot read ${configFile}: ${errorMessage(err)}`);
    console.error("The bridge did not start.");
    return null;
  }
}

async function main(): Promise<void> {
  const version = readVersion();
  const config = loadConfig();
  if (config === null) {
    process.exitCode = 1;
    return;
  }

  const { state, problem: stateProblem } = loadState(stateFile);
  if (stateProblem !== null) {
    console.log(`Note: ${stateProblem}. What could not be read starts from its default (the automation off, no alert stream).`);
  }

  const journal = new FileJournal(logsDir, systemClock, [config.token]);
  // The alert stream's token is a secret too: the log replaces it wherever it would turn up.
  if (state.feed !== null) journal.addSecret(state.feed.token);
  const link = new TwsLink({
    factory: createIbApi,
    host: config.tws.host,
    port: config.tws.port,
    clientId: config.tws.clientId,
  });
  const bridge = new Bridge({
    config,
    link,
    journal,
    version,
    saveHalted: (halted) => persistHalted(configFile, halted),
    say,
  });
  // The automation's two halves: the watch sells what it bought (and, with order.watchStop, rescues
  // stuck stops on clicked orders), the trader decides what it buys.
  const watch = new ExitWatch({ auto: config.auto, watchClickStops: config.order.watchStop, bridge, link, journal, say });
  // …and a buy of its that has triggered and does not fill is cancelled (auto.entryUnfilledSec; nothing with 0).
  const entryGuard = new EntryGuard({ unfilledSec: config.auto.entryUnfilledSec, bridge, journal, say });
  // For the data alone: TWS's own candles of every stock that had a yellow POP (auto.saveCandles).
  const candles = config.auto.saveCandles ? new CandleSaver({ bridge, journal, dir: path.join(logsDir, "candles") }) : null;
  // …and its 5-second candles of the hour around each POP it buys or would buy, and each yellow POP of another candle (auto.saveFineCandles).
  const fineCandles = config.auto.saveFineCandles ? new FineCandleSaver({ bridge, journal, dir: path.join(logsDir, "candles-5s") }) : null;
  // …and, watching only, the volume delta of every held position's 3-minute candles from the same 5-second candles (auto.deltaWatch).
  const deltaWatch = config.auto.deltaWatch ? new DeltaWatch({ bridge, journal, dir: path.join(logsDir, "delta"), say }) : null;
  // …and, watching only, the 1-minute POPs judged by their candle's delta (auto.deltaEntryWatch): what it would buy, written down.
  const deltaEntry = config.auto.deltaEntryWatch ? new DeltaEntryWatch({ auto: config.auto, bridge, journal, dir: path.join(logsDir, "delta-entry"), say }) : null;
  const auto = new AutoTrader({
    config,
    bridge,
    journal,
    state,
    saveState: (next) => saveState(stateFile, next),
    feed: (onSetup) => new AlertFeed({ onSetup }),
    say,
    onDecided: (decision) => {
      candles?.note(decision.ticker, decision.alert_at);
      if (decision.action === "placed" || decision.action === "would_place") fineCandles?.note(decision.ticker, decision.alert_at);
    },
    // 2026-12-02: a gray POP's stock too (on the 3-minute alert most POPs are gray)
    onGrayPop: (ticker, alertAt) => candles?.note(ticker, alertAt),
    // 2026-12-10: a yellow POP of another candle than the automation trades (auto.popCandleMinutes): the data is all it is for
    onRecordedPop: (ticker, alertAt, pop) => {
      candles?.note(ticker, alertAt);
      fineCandles?.note(ticker, alertAt);
      deltaEntry?.note(pop);
    },
    // 2026-12-12: …and a yellow POP of the candle it does trade: the same two follow it, whatever the plan decides
    // (its stock's one-minute candles come with the decision, above). The delta entry watch takes 1-minute POPs only.
    onYellowPop: (ticker, alertAt, pop) => {
      fineCandles?.note(ticker, alertAt);
      deltaEntry?.note(pop);
    },
  });
  const server = createBridgeServer({
    bridge,
    auto,
    token: config.token,
    allowedOrigins: config.allowedOrigins,
    journal,
  });

  try {
    await listenOnLoopback(server, config.http.port);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    console.error(
      code === "EADDRINUSE"
        ? `Port ${config.http.port} is taken: is the bridge already running? (http.port in config.json)`
        : `Cannot listen on 127.0.0.1:${config.http.port}: ${errorMessage(err)}`,
    );
    process.exitCode = 1;
    return;
  }

  const portKind = config.tws.port === 7497 ? " (TWS paper)" : config.tws.port === 7496 ? " (TWS LIVE)" : "";
  console.log(`tws-bridge ${version}`);
  console.log(`  config   ${configFile}`);
  console.log(`  log      ${logsDir}${path.sep}`);
  console.log(`  http     http://127.0.0.1:${config.http.port}   origins: ${config.allowedOrigins.join(", ") || "none"}`);
  console.log(`  TWS      ${config.tws.host}:${config.tws.port}${portKind}, client id ${config.tws.clientId}, display group ${config.displayGroup}`);
  console.log(
    `  orders   ${config.paperOnly ? "paper accounts only" : "LIVE ACCOUNTS ALLOWED (paperOnly is off)"}` +
      `${config.order.watchStop ? ", stop guard ON" : ""}` +
      `${config.enabled ? "" : ", DISABLED"}${config.halted ? ", HALTED" : ""}`,
  );
  const a = config.auto;
  const autoMode =
    auto.mode === "on" ? "ON: it places orders by itself" : auto.mode === "watch" ? "WATCH ONLY: it places nothing" : "off";
  // Each range in New York's time, as it is set, and on this computer's clock, as it is lived.
  const today = nyDate(Date.now());
  const here = (hhmm: string): string => new Date(nyInstant(today, minutesOfDay(hhmm) ?? 0)).toTimeString().slice(0, 5);
  const ranges = a.windows
    .map(
      (w) =>
        `${w.start}-${w.end} New York (${here(w.start)}-${here(w.end)} here): ${formatUsd(w.amountUsd)} a buy, ` +
        `${windowTrades(w)} trades (${formatUsd(w.budgetUsd)})`,
    )
    .join("; ");
  console.log(
    `  auto     ${autoMode}. Yellow POPs, ${ranges}. At most ${a.maxWaiting} buys waiting at once, buy if >= ${a.entryFrom === "high" ? `the POP candle's high + ${a.entryOverHighPct}%` : `+${a.entryStopPct}%`} (${Math.round(a.entryValidSec / 60)} min${a.entryUnfilledSec > 0 ? `; cancelled when it has triggered and filled nothing in ${a.entryUnfilledSec} s` : ""}), ` +
      `take-profit +${a.takeProfitPct}%${a.takeProfitPortion < 1 ? ` on ${Math.round(a.takeProfitPortion * 100)}% of the shares` : ""}, ` +
      `stop -${a.stopPct}%` +
      `${a.stopToEntryAtPct > 0 ? `, to the entry at +${a.stopToEntryAtPct}%` : ""}` +
      `${
        a.takeProfitPortion < 1 && a.trailSteps.length > 0
          ? `, then trailing ${a.trailSteps.map((step) => `${step.trailPct}% from +${step.fromPct}%`).join(", ")}`
          : a.takeProfitPortion < 1 && a.trailPct > 0
            ? `, then trailing ${a.trailPct}%`
            : ""
      }` +
      `${a.runOverBand ? `, kept past the take-profit while the price runs over the ${a.runBandMinutes}-minute Bollinger band (stop to +${a.runStopPct}%, sold at a close under the band)` : ""}` +
      `${
        a.earlyCut === "off"
          ? ""
          : `, a trade never ${a.earlyCutUpPct}% up ${a.earlyCut === "sell" ? "sold" : "written down (watching only, nothing sold)"} at a 3-minute close ${a.earlyCutUnderPct}% under the buy`
      }` +
      `${a.minPrice > 0 ? `, alerts from ${formatUsd(a.minPrice)}` : ""}` +
      `${a.minRanPct > 0 ? `, pops from ${a.minRanPct}% above the basis` : ""}` +
      `${a.minRvol1 > 0 ? `, list stocks from RVol 1m ${a.minRvol1.toLocaleString("en-US")}%` : ""}` +
      `${a.maxBandWidthPct > 0 ? `, the band no wider than ${a.maxBandWidthPct}% before the pop` : ""}` +
      `${a.needCloseOverBand ? ", the POP candle closed over the band" : ""}` +
      `${a.popCandleMinutes > 0 ? `, only alerts of ${a.popCandleMinutes}-minute candles (a POP of another candle is written down${a.saveFineCandles ? ", its 5-second candles kept" : ""}, never bought)` : ""}` +
      `${a.entryFrom === "high" && a.maxTriggerGapPct > 0 ? `, trigger at most ${a.maxTriggerGapPct}% over the alert` : ""}` +
      `${a.maxSpreadPct > 0 ? `, bid and ask no further apart than ${a.maxSpreadPct}%` : ""}` +
      `${a.cashUsd > 0 ? `, at most ${formatUsd(a.cashUsd)} spent a day (POPs and BKs together, by the fills)` : ""}` +
      `${a.checkCash ? ", the account's settled cash read from TWS before each buy" : ""}` +
      `${a.paperOnly ? ", paper accounts only" : ", LIVE ACCOUNTS ALLOWED (auto.paperOnly is off)"}` +
      `${
        a.backWatch
          ? (a.backBuy
              ? `; the BK channel BUYS when the automation is On (at the ${a.backNeedClose ? "close" : "line"} + ${a.backLimitPct}%, waiting ${a.backValidSec} s, ` +
                (a.backExit === "pop"
                  ? `the POP's exit: ${Math.round(a.takeProfitPortion * 100)}% at +${a.takeProfitPct}%, stop -${a.stopPct}%` +
                    (a.backTrailSteps.length > 0 ? `, its own trail ${a.backTrailSteps.map((step) => `${step.trailPct}% from +${step.fromPct}%`).join(", ")}` : "") +
                    ")"
                  : `all at +${a.backTakeProfitPct}%, stop -${a.backStopPct}%)`)
              : "; the BK channel WATCHES (it places nothing)") +
            `: a BACK within ${a.backMaxCandles} candles of a ${a.backAnyPop ? "POP (gray ones too)" : "yellow POP"}, under the POP's price` +
            (a.backNeedClose ? ", sent at its candle's close above the basis" : "") +
            (a.backMaxBandWidthPct > 0 ? `, its POP's band no wider than ${a.backMaxBandWidthPct}%` : "") +
            (a.backNeedGreenPop ? ", its POP's candle green" : "") +
            (a.backPerTicker > 1 ? `, up to ${a.backPerTicker} a stock, one after the other` : "")
          : ""
      }` +
      `${a.logQuotes || a.saveCandles || a.saveFineCandles ? `; for the data: ${[a.logQuotes ? "bid and ask at each POP" : "", a.saveCandles ? "the day's candles of each POP stock (gray POPs too) and BK stock" : "", a.saveFineCandles ? "5-second candles of the hour around each POP it buys or would buy" : ""].filter(Boolean).join(", ")}` : ""}` +
      `${a.deltaWatch ? "; the delta of every held position's 3-minute candles is watched and written down (5-second candles; nothing is sold by it)" : ""}` +
      `${a.deltaEntryWatch ? `; the 1-minute POPs are judged by their candle's delta and written down (at ${a.deltaEntryCutPct}% or more: would buy as now; under it: followed ${a.deltaEntryWaitMin} min for a bought candle closing over the POP's high; 1-second candles; nothing is bought by it)` : ""}` +
      `${state.feed === null ? "; no alert stream yet (the dashboard sets it)" : ""}`,
  );
  journal.write("start", {
    version,
    http_port: config.http.port,
    tws_port: config.tws.port,
    paper_only: config.paperOnly,
    enabled: config.enabled,
    halted: config.halted,
    order: config.order,
    limits: config.limits,
    auto: config.auto,
    auto_mode: auto.mode,
    alert_stream: state.feed?.server ?? null,
  });

  link.start();
  candles?.start();
  fineCandles?.start();
  deltaWatch?.start();
  deltaEntry?.start();

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    say(`${signal}: stopping. Orders already in TWS stay in TWS.`);
    journal.write("stop", { signal });
    auto.close();
    entryGuard.close();
    candles?.stop();
    fineCandles?.stop();
    deltaWatch?.stop();
    deltaEntry?.close();
    const finish = (): void => {
      watch.close();
      bridge.close();
      link.stop();
      server.close(() => process.exit(0));
      server.closeAllConnections();
      setTimeout(() => process.exit(0), 2000).unref();
    };
    // A take-profit the exit watch has moved out of the way for a trade it has not kept goes back
    // first (`auto.runOverBand`): TWS gets a few seconds to take it, no more.
    let settled = false;
    const back = watch.putBack().then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    const wait = new Promise<void>((resolve) => setTimeout(resolve, 3000).unref());
    void Promise.race([back, wait]).finally(() => {
      if (!settled) say("stopping before TWS answered about a take-profit being put back: look at the automation's take-profits in TWS");
      finish();
    });
  };
  // A closed Terminal window is a stop like the others (SIGHUP).
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => shutdown(signal));
}

void main();
