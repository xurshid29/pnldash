import fs from "node:fs";
import path from "node:path";
import type { Contract } from "@stoqey/ib";
import type { ArmedBounceFollow, ArmedBounceRecord } from "./bounce.js";
import { EMA_TIMEFRAMES } from "./order.js";
import type { EmaTimeframe } from "./order.js";

/**
 * armed.json: local disk snapshot of active armed bounce watches (`waiting` / `touched`),
 * written atomically by `tws-bridge` so active arms survive HUD quits, bridge restarts,
 * and Mac reboots without leaving this machine.
 */

export interface PersistedContract {
  conId: number;
  symbol: string;
  secType: string;
  exchange: string;
  currency: string;
  primaryExch?: string;
}

export interface PersistedArm {
  record: ArmedBounceRecord;
  contract: PersistedContract;
  date: string;
  goodUntilMs: number;
}

export interface ArmedSnapshot {
  version: 1;
  seq: number;
  savedAt: string;
  arms: PersistedArm[];
}

export interface ArmedStore {
  load(): { snapshot: ArmedSnapshot; problem: string | null };
  save(snapshot: ArmedSnapshot): void;
}

const VALID_TFS: ReadonlySet<string> = new Set(EMA_TIMEFRAMES);

export function emptyArmedSnapshot(): ArmedSnapshot {
  return { version: 1, seq: 0, savedAt: "", arms: [] };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFinitePositive(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

function isFiniteNonNeg(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

function isNullableString(v: unknown): v is string | null {
  return v === null || typeof v === "string";
}

function isNullablePositive(v: unknown): v is number | null {
  return v === null || isFinitePositive(v);
}

function isValidTf(v: unknown): v is EmaTimeframe {
  return typeof v === "string" && VALID_TFS.has(v);
}

export function serializeContract(contract: Contract, fallbackConId: number, fallbackSymbol: string): PersistedContract {
  const out: PersistedContract = {
    conId: typeof contract.conId === "number" && contract.conId > 0 ? contract.conId : fallbackConId,
    symbol: typeof contract.symbol === "string" && contract.symbol.length > 0 ? contract.symbol : fallbackSymbol,
    secType: typeof contract.secType === "string" && contract.secType.length > 0 ? contract.secType : "STK",
    exchange: typeof contract.exchange === "string" && contract.exchange.length > 0 ? contract.exchange : "SMART",
    currency: typeof contract.currency === "string" && contract.currency.length > 0 ? contract.currency : "USD",
  };
  if (typeof contract.primaryExch === "string" && contract.primaryExch.length > 0) {
    out.primaryExch = contract.primaryExch;
  }
  return out;
}

export function deserializeContract(c: PersistedContract): Contract {
  const out: Contract = {
    conId: c.conId,
    symbol: c.symbol,
    secType: c.secType as Contract["secType"],
    exchange: c.exchange,
    currency: c.currency,
  };
  if (c.primaryExch !== undefined && c.primaryExch.length > 0) {
    out.primaryExch = c.primaryExch;
  }
  return out;
}

function parseFollow(raw: unknown): ArmedBounceFollow | null | undefined {
  if (raw === null || raw === undefined) return null;
  if (!isPlainObject(raw)) return undefined;
  if (
    typeof raw["ema_len"] !== "number" ||
    !Number.isInteger(raw["ema_len"]) ||
    raw["ema_len"] < 2 ||
    raw["ema_len"] > 200 ||
    !isValidTf(raw["ema_tf"]) ||
    !isFiniteNonNeg(raw["offset_pct"]) ||
    typeof raw["project_ema"] !== "boolean" ||
    !isFinitePositive(raw["ema"]) ||
    typeof raw["moves"] !== "number" ||
    !Number.isInteger(raw["moves"]) ||
    raw["moves"] < 0 ||
    !isNullableString(raw["last_checked_at"])
  ) {
    return undefined;
  }
  return {
    ema_len: raw["ema_len"],
    ema_tf: raw["ema_tf"],
    offset_pct: raw["offset_pct"],
    project_ema: raw["project_ema"],
    ema: raw["ema"],
    moves: raw["moves"],
    last_checked_at: raw["last_checked_at"],
  };
}

function parsePersistedArm(raw: unknown): PersistedArm | null {
  if (!isPlainObject(raw)) return null;
  const rec = raw["record"];
  const ctr = raw["contract"];
  const date = raw["date"];
  const goodUntilMs = raw["goodUntilMs"];
  if (!isPlainObject(rec) || !isPlainObject(ctr) || typeof date !== "string" || !isFinitePositive(goodUntilMs)) {
    return null;
  }
  const state = rec["state"];
  if (state !== "waiting" && state !== "touched") return null;
  if (
    typeof rec["arm_id"] !== "string" ||
    rec["arm_id"].length === 0 ||
    typeof rec["ticker"] !== "string" ||
    rec["ticker"].length === 0 ||
    typeof rec["conid"] !== "number" ||
    !Number.isInteger(rec["conid"]) ||
    rec["conid"] <= 0 ||
    typeof rec["armed_at"] !== "string" ||
    typeof rec["good_until"] !== "string" ||
    !isNullableString(rec["stage"]) ||
    !isNullableString(rec["alert_id"]) ||
    !isFinitePositive(rec["alert_price"]) ||
    !isNullableString(rec["alert_at"]) ||
    typeof rec["quick"] !== "boolean" ||
    !isFinitePositive(rec["target"]) ||
    !isFinitePositive(rec["floor"]) ||
    !isFinitePositive(rec["max_chase"]) ||
    !isFinitePositive(rec["bounce_pct"]) ||
    !isFinitePositive(rec["max_dip_pct"]) ||
    typeof rec["reclaim_target"] !== "boolean" ||
    !isFiniteNonNeg(rec["max_pullback_pct"]) ||
    !isFiniteNonNeg(rec["confirm_sec"]) ||
    !isNullablePositive(rec["peak_price"]) ||
    !isFiniteNonNeg(rec["take_profit_pct"]) ||
    !isFiniteNonNeg(rec["stop_pct"]) ||
    !isNullablePositive(rec["qty"]) ||
    !isNullablePositive(rec["amount_usd"]) ||
    !isNullablePositive(rec["dip_low"]) ||
    !isNullablePositive(rec["trigger_price"]) ||
    !isNullableString(rec["note"])
  ) {
    return null;
  }
  if (state === "touched" && (rec["dip_low"] === null || rec["trigger_price"] === null)) {
    return null;
  }
  const follow = parseFollow(rec["follow"]);
  if (follow === undefined) return null;

  const emaLen = rec["ema_len"] === undefined ? null : rec["ema_len"];
  const emaTf = rec["ema_tf"] === undefined ? null : rec["ema_tf"];
  const projectEma = rec["project_ema"] === undefined ? null : rec["project_ema"];
  const eodExit = rec["eod_exit"] === undefined ? null : rec["eod_exit"];
  const eodExitAt = rec["eod_exit_at"] === undefined ? null : rec["eod_exit_at"];
  if (emaLen !== null && (typeof emaLen !== "number" || !Number.isInteger(emaLen) || emaLen < 2 || emaLen > 200)) return null;
  if (emaTf !== null && !isValidTf(emaTf)) return null;
  if (projectEma !== null && typeof projectEma !== "boolean") return null;
  if (!isNullableString(eodExit) || !isNullableString(eodExitAt)) return null;

  if (
    typeof ctr["conId"] !== "number" ||
    !Number.isInteger(ctr["conId"]) ||
    ctr["conId"] <= 0 ||
    typeof ctr["symbol"] !== "string" ||
    ctr["symbol"].length === 0 ||
    typeof ctr["secType"] !== "string" ||
    typeof ctr["exchange"] !== "string" ||
    typeof ctr["currency"] !== "string"
  ) {
    return null;
  }
  const contract: PersistedContract = {
    conId: ctr["conId"],
    symbol: ctr["symbol"],
    secType: ctr["secType"],
    exchange: ctr["exchange"],
    currency: ctr["currency"],
    ...(typeof ctr["primaryExch"] === "string" && ctr["primaryExch"].length > 0 ? { primaryExch: ctr["primaryExch"] } : {}),
  };

  const record: ArmedBounceRecord = {
    arm_id: rec["arm_id"],
    ticker: rec["ticker"].toUpperCase(),
    conid: rec["conid"],
    armed_at: rec["armed_at"],
    good_until: rec["good_until"],
    stage: rec["stage"],
    alert_id: rec["alert_id"],
    alert_price: rec["alert_price"],
    alert_at: rec["alert_at"],
    quick: rec["quick"],
    target: rec["target"],
    floor: rec["floor"],
    max_chase: rec["max_chase"],
    bounce_pct: rec["bounce_pct"],
    max_dip_pct: rec["max_dip_pct"],
    reclaim_target: rec["reclaim_target"],
    max_pullback_pct: rec["max_pullback_pct"],
    confirm_sec: rec["confirm_sec"],
    peak_price: rec["peak_price"],
    confirming_since: null,
    take_profit_pct: rec["take_profit_pct"],
    stop_pct: rec["stop_pct"],
    qty: rec["qty"],
    amount_usd: rec["amount_usd"],
    state,
    dip_low: rec["dip_low"],
    trigger_price: rec["trigger_price"],
    last: null,
    bid: null,
    ask: null,
    last_tick_at: null,
    quote_error: null,
    ema_len: emaLen,
    ema_tf: emaTf,
    project_ema: projectEma,
    eod_exit: eodExit,
    eod_exit_at: eodExitAt,
    follow,
    note: rec["note"],
    reason: null,
    order_id: null,
    ended_at: null,
  };

  return { record, contract, date, goodUntilMs };
}

export function loadArmedFile(file: string): { snapshot: ArmedSnapshot; problem: string | null } {
  const name = path.basename(file);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { snapshot: emptyArmedSnapshot(), problem: null };
    const code = (err as NodeJS.ErrnoException).code;
    return {
      snapshot: emptyArmedSnapshot(),
      problem: `${name} cannot be read (${code ?? (err instanceof Error ? err.message : String(err))})`,
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { snapshot: emptyArmedSnapshot(), problem: `${name} is not valid JSON` };
  }
  if (!isPlainObject(raw)) {
    return { snapshot: emptyArmedSnapshot(), problem: `${name}: expected a JSON object` };
  }
  const seq = typeof raw["seq"] === "number" && Number.isInteger(raw["seq"]) && raw["seq"] >= 0 ? raw["seq"] : 0;
  const savedAt = typeof raw["savedAt"] === "string" ? raw["savedAt"] : "";
  const rawArms = Array.isArray(raw["arms"]) ? raw["arms"] : [];
  const arms: PersistedArm[] = [];
  let dropped = 0;
  for (const item of rawArms) {
    const parsed = parsePersistedArm(item);
    if (parsed !== null) arms.push(parsed);
    else dropped += 1;
  }
  const problem = dropped > 0 ? `${name}: ignored ${dropped} malformed armed entr${dropped === 1 ? "y" : "ies"}` : null;
  return { snapshot: { version: 1, seq, savedAt, arms }, problem };
}

export function saveArmedFile(file: string, snapshot: ArmedSnapshot): void {
  const tmp = `${file}.tmp`;
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function fileArmedStore(file: string): ArmedStore {
  return {
    load: () => loadArmedFile(file),
    save: (snapshot) => saveArmedFile(file, snapshot),
  };
}
