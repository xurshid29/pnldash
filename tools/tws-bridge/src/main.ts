import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fileArmedStore } from "./armed-store.js";
import { AutoTrader } from "./auto.js";
import { Bridge } from "./bridge.js";
import { CandleSaver } from "./candles.js";
import { ConfigError, loadOrCreateConfig, minutesOfDay, persistHalted, windowTrades } from "./config.js";
import type { Config } from "./config.js";
import { errorMessage } from "./errors.js";
import { AlertFeed } from "./feed.js";
import { FineCandleSaver } from "./fine-candles.js";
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
/** Active armed bounce watches persisted locally so they survive HUD/bridge restarts. */
const armedFile = path.join(root, "armed.json");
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
    armedStore: fileArmedStore(armedFile),
    say,
  });
  // Exit watch: TP + Stop rescue for automation orders; Stop rescue only for clicked orders when `order.watchStop` is on.
  const watch = new ExitWatch({ auto: config.auto, watchClickStops: config.order.watchStop, bridge, link, journal, say });
  // Passive candle savers: save TWS 1-minute + 5-second candles for cyan PULL stocks so WatchOnly decisions can be graded.
  const candles = config.auto.saveCandles ? new CandleSaver({ bridge, journal, dir: path.join(logsDir, "candles") }) : null;
  const fineCandles = config.auto.saveFineCandles ? new FineCandleSaver({ bridge, journal, dir: path.join(logsDir, "candles-5s") }) : null;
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
      fineCandles?.note(decision.ticker, decision.alert_at);
    },
    // A gray 2T on the Momentum list: its 1-minute candles, so the script's filters can be graded on what they refused.
    onGrayT2: (ticker, alertAt) => candles?.note(ticker, alertAt),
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
  const today = nyDate(Date.now());
  const here = (hhmm: string): string => new Date(nyInstant(today, minutesOfDay(hhmm) ?? 0)).toTimeString().slice(0, 5);
  const fmtRanges = (ws: typeof a.windows): string =>
    ws
      .map(
        (w) =>
          `${w.start}-${w.end} New York (${here(w.start)}-${here(w.end)} here): ${formatUsd(w.amountUsd)} a buy, ` +
          `${windowTrades(w)} trades (${formatUsd(w.budgetUsd)})`,
      )
      .join("; ");
  console.log(
    `  auto     ${autoMode}` +
      `${a.cashUsd > 0 ? `, daily cash cap ${formatUsd(a.cashUsd)}` : ""}` +
      `${a.checkCash ? ", TWS settled cash check ON" : ""}` +
      `${a.paperOnly ? ", paper accounts only" : ", LIVE ACCOUNTS ALLOWED (auto.paperOnly is off)"}` +
      `${a.saveCandles || a.saveFineCandles ? `; saving ${[a.saveCandles ? "1m" : "", a.saveFineCandles ? "5s" : ""].filter(Boolean).join(" + ")} candles` : ""}` +
      `${state.feed === null ? "; no alert stream yet (the dashboard sets it)" : ""}`,
  );
  if (a.pullEnabled) {
    console.log(
      `  auto:PL  Option A cyan PULLs, ${fmtRanges(a.windows)}. ` +
        `Limit @ 20 EMA + ${a.entryLimitOffsetPct}% (${Math.round(a.entryValidSec / 60)}m GTD), ` +
        `TP +${a.takeProfitPct}%, stop -${a.stopPct}% (limit -${a.stopLimitOffsetPct}%), ` +
        `max ${a.maxWaiting} waiting, max ${a.maxPerTicker}/ticker` +
        `${a.maxStopsPerDay > 0 ? `, kill-switch ${a.maxStopsPerDay} stops` : ""}` +
        `${a.candleMinutes > 0 ? `, ${a.candleMinutes}m` : ""}` +
        `${a.minPrice > 0 ? `, EMA >= ${formatUsd(a.minPrice)}` : ""}` +
        `${a.minUsd5K > 0 ? `, 5m >= $${a.minUsd5K}K` : ""}` +
        `${a.minSlopePct > 0 ? `, slope >= +${a.minSlopePct}%` : ""}` +
        `${a.maxSpreadPct > 0 ? `, spread <= ${a.maxSpreadPct}%` : ""}` +
        `${a.entryLimitMaxBelowPct > 0 ? `, anti-knife <= ${a.entryLimitMaxBelowPct}%` : ""}` +
        `${a.maxRedDeltaPct > 0 ? `, RVD skip red <= -${a.maxRedDeltaPct}%` : ""}`,
    );
  }
  const t2 = a.t2;
  if (t2.enabled) {
    console.log(
      `  auto:2T  15m 2T${t2.momentumOnly ? " (Momentum-only)" : ""}, ${fmtRanges(t2.windows)}. ` +
        `${t2.waitForClose ? "Wait candle #2 close -> " : ""}Static limit @ ${t2.candleMinutes}m Proj EMA ${t2.emaLen} + ${t2.entryLimitOffsetPct}% (${Math.round(t2.entryValidSec / 60)}m GTD, Follow OFF), ` +
        `TP +${t2.takeProfitPct}%, stop -${t2.stopPct}% (limit -${t2.stopLimitOffsetPct}%), ` +
        `max ${t2.maxWaiting} waiting, max ${t2.maxPerTicker}/ticker` +
        `${t2.maxStopsPerDay > 0 ? `, kill-switch ${t2.maxStopsPerDay} stops` : ""}` +
        `${t2.minUsd30K > 0 ? `, 30m >= $${t2.minUsd30K}K` : ""}` +
        `${t2.minSlopePct > 0 || t2.maxSlopePct > 0 ? `, slope +${t2.minSlopePct}..${t2.maxSlopePct > 0 ? `${t2.maxSlopePct}%` : "inf"}` : ""}` +
        `${t2.minC1SlopePct > 0 ? `, c1 >= +${t2.minC1SlopePct}%` : ""}` +
        `${t2.maxSpreadPct > 0 ? `, spread <= ${t2.maxSpreadPct}%` : ""}` +
        `${t2.entryLimitMaxBelowPct > 0 ? `, anti-knife <= ${t2.entryLimitMaxBelowPct}%` : ""}` +
        `${t2.maxRedDeltaPct > 0 ? `, RVD skip red <= -${t2.maxRedDeltaPct}%` : ""}`,
    );
  }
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

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    say(`${signal}: stopping. Orders already in TWS stay in TWS.`);
    journal.write("stop", { signal });
    auto.close();
    candles?.stop();
    fineCandles?.stop();
    watch.close();
    bridge.close();
    link.stop();
    server.close(() => process.exit(0));
    server.closeAllConnections();
    setTimeout(() => process.exit(0), 2000).unref();
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => shutdown(signal));
}

void main();
