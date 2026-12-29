import { BarSizeSetting, EventName, isNonFatalError, WhatToShow } from "@stoqey/ib";
import type { Contract, ContractDetails, Execution, Order } from "@stoqey/ib";
import type { IbApi, IbApiFactory } from "./ib.js";
import { nyInstant } from "./time.js";

/**
 * Parses the `time` field TWS sends on `historicalData` events into Unix epoch seconds.
 * With `formatDate = 2`, intraday bars arrive as epoch-second digits (`"1798534800"`), while
 * daily (`1 day`) bars always arrive as 8-digit exchange calendar dates (`"YYYYMMDD"`).
 * Daily bars are anchored at 04:00 New York (`nyInstant(date, 240)`) so they sit inside the US
 * session in both EST and EDT, stay `<= nowMs` throughout pre-market and regular hours, and
 * close cleanly 12 hours later at the 16:00 ET RTH close.
 */
export function parseHistoricalBarTime(raw: string): number | null {
  const trimmed = String(raw).trim();
  if (/^\d{8}$/.test(trimmed)) {
    const year = Number(trimmed.slice(0, 4));
    const month = Number(trimmed.slice(4, 6));
    const day = Number(trimmed.slice(6, 8));
    if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
    const ms = nyInstant(`${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6, 8)}`, 4 * 60);
    return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null;
  }
  const t = Number(trimmed);
  return Number.isFinite(t) && t > 0 ? t : null;
}

/**
 * TWS reports an error against "an id", and request ids share that number space with order ids.
 * The bridge's own request ids start here, far above any order id, so an error about a lookup can
 * never be read as an error about an order.
 */
export const REQUEST_ID_BASE = 900_000_000;

/**
 * TWS tick types of the real-time bid, ask and last trade. The delayed ones (types 66, 67 and 68)
 * are never used as a price.
 */
const TICK_BID = 1;
const TICK_ASK = 2;
const TICK_LAST = 4;

/** What a quote stream passes on, by tick type: only these three, so a delayed tick is never one. */
const STREAM_FIELDS = new Map<number, QuoteField>([
  [TICK_BID, "bid"],
  [TICK_ASK, "ask"],
  [TICK_LAST, "last"],
]);

/**
 * TWS lost / got back its own connection to IB's servers (the socket to TWS stays up): 1100 when
 * it drops, 2110 when the bridge connects while it is down, 1101 / 1102 when it is back.
 */
const CODE_SERVER_LINK_LOST = [1100, 2110];
const CODE_SERVER_LINK_BACK = [1101, 1102];

/** "Market data farm connection is OK" and the like: said on every connect, not worth a log line. */
const QUIET_INFO_CODES = new Set([2104, 2106, 2107, 2108, 2158]);

/** Market-data / HMDS farm outage & recovery codes reported by TWS. */
const CODE_MARKET_DATA_BROKEN = 2103;
const CODE_MARKET_DATA_OK = 2104;
const CODE_HMDS_BROKEN = 2105;
const CODE_HMDS_OK = 2106;
const CODE_COMPETING_SESSION = 10197;
const CODE_HMDS_ERROR = 162;

function isUsEquityMarketFarm(message: string): boolean {
  // Ignore unrelated FX/EU/Asia farms (cashfarm, eufarm, hfarm...); flag usfarm* or unspecified farm.
  return /\busfarm\b/i.test(message) || !/:[a-z0-9._-]+$/i.test(message.trim());
}

function isUsHmdsFarm(message: string): boolean {
  return /\bushmds\b/i.test(message) || !/:[a-z0-9._-]+$/i.test(message.trim());
}

function isCompetingSessionError(code: number, message: string): boolean {
  if (code === CODE_COMPETING_SESSION) return true;
  if (code === CODE_HMDS_ERROR && /different ip address|competing/i.test(message)) return true;
  return false;
}

export interface MarketDataIssue {
  code: number;
  message: string;
}

export class NotConnectedError extends Error {
  constructor(message = "TWS is not connected") {
    super(message);
    this.name = "NotConnectedError";
  }
}

/** TWS answered a request with an error. */
export class TwsRequestError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = "TwsRequestError";
    this.code = code;
  }
}

export class TwsTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TwsTimeoutError";
  }
}

export interface OrderStatusEvent {
  orderId: number;
  status: string;
  filled: number;
  remaining: number;
  avgFillPrice: number;
  /** TWS's reason an order is held in `PreSubmitted` (e.g. `"locate"` for short-sale locate, `"child"` for bracket child). */
  whyHeld?: string;
}

export interface ExecutionEvent {
  orderId: number;
  execId: string;
  shares: number;
  price: number;
  cumQty: number | null;
  avgPrice: number | null;
  time: string | null;
}

export interface OrderMessageEvent {
  orderId: number;
  code: number;
  message: string;
  /** True for TWS warnings and notices that do not stop the order. */
  nonFatal: boolean;
}

/**
 * TWS's own report of an order of this client, as it stands in TWS now: sent after the order is
 * placed or changed (by the bridge or by hand in TWS) and in answer to `syncOrders`.
 */
export interface OpenOrderEvent {
  orderId: number;
  /** "BUY" or "SELL", when TWS says. */
  action: string | null;
  /** The order's whole quantity (filled and unfilled together). */
  totalQuantity: number | null;
  /** The limit price; for a stop-limit order, the stop's own limit. */
  lmtPrice: number | null;
  /** For a stop-limit order, the stop (trigger) price. */
  auxPrice: number | null;
}

/** One value of an account's summary (`reqAccountSummary`): "SettledCash" = "1500.00" "USD", and the like. */
export interface AccountValue {
  account: string;
  tag: string;
  value: string;
  currency: string;
}

/** One line of the accounts' positions. */
export interface PositionRow {
  account: string;
  conid: number;
  /** Shares held: positive = long, negative = short. */
  position: number;
}

export interface LinkHandlers {
  onUp?(info: { accounts: string[]; nextValidId: number }): void;
  onAccounts?(accounts: string[]): void;
  onDown?(reason: string): void;
  /** TWS got its own connection to IB's servers back (1101 / 1102) after losing it (sleep/wake, Wi-Fi drop). */
  onServerLinkBack?(): void;
  /** Both `openOrderEnd` and `execDetailsEnd` have arrived for a `syncOrders()` call; carries this client's open order ids. */
  onSyncEnd?(openOrderIds: Set<number>): void;
  onOrderStatus?(event: OrderStatusEvent): void;
  onExecution?(event: ExecutionEvent): void;
  onOrderMessage?(event: OrderMessageEvent): void;
  onOpenOrder?(event: OpenOrderEvent): void;
  /** TWS listed its display groups: once per connection, if it answers at all. */
  onDisplayGroups?(groups: number[]): void;
  /** A display group said what it shows: `"<conid>@<exchange>"`, `"none"` or `"combo"`. */
  onDisplayGroupShows?(group: number, contractInfo: string, detail: DisplayGroupEvent): void;
  /** Things worth a log line: TWS notices, display-group answers, lookup errors that came late. */
  onNote?(kind: string, fields: Record<string, unknown>): void;
}

export interface LinkOptions {
  factory: IbApiFactory;
  host: string;
  port: number;
  clientId: number;
  reconnectMinMs?: number;
  reconnectMaxMs?: number;
  handshakeTimeoutMs?: number;
  maxReqPerSec?: number;
  /** The gap between two messages the bridge sends for itself rather than for a click. */
  backgroundGapMs?: number;
}

export interface DisplayGroupContent {
  id: number;
  /** What TWS last said the group shows, or null when it has not said. */
  contractInfo: string | null;
}

/** The rest of a `displayGroupUpdated` event, for the log. */
export interface DisplayGroupEvent {
  /** The contract-info string exactly as TWS sent it. */
  raw: string;
  /** The request id of the group's subscription the event came under. */
  requestId: number;
}

/** What a `/focus` put on the wire. */
export interface FocusSent {
  /** The request id of the group's subscription: `updateDisplayGroup` goes out under it. */
  requestId: number;
  /** The string sent to TWS: `"<conid>@SMART"`. */
  contractInfo: string;
}

export type QuoteField = "bid" | "ask" | "last";

export interface QuoteListener {
  onPrice(field: QuoteField, price: number): void;
  /** TWS refused the stream or ended it: the stream is over and its id is dead. */
  onError?(code: number, message: string): void;
}

/** One one-minute candle of trades as TWS has it: its start (epoch seconds), prices, shares and number of trades. */
export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  n: number;
}

/** One quote stream: who hears it, and the connection it was asked for on. */
interface QuoteStream {
  listener: QuoteListener;
  api: IbApi;
}

type Pending =
  | {
      kind: "contract";
      items: ContractDetails[];
      resolve: (items: ContractDetails[]) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  | {
      kind: "candles";
      items: Candle[];
      resolve: (items: Candle[]) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  | {
      kind: "summary";
      items: AccountValue[];
      resolve: (items: AccountValue[]) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  | {
      kind: "snapshot";
      /** The tick type waited for: the bid or the ask. */
      field: number;
      resolve: (price: number | null) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    };

/** One read of the positions in flight; a second caller in the meantime gets the same answer. */
interface PositionsRead {
  rows: PositionRow[];
  waiters: Array<{ resolve: (rows: PositionRow[]) => void; reject: (err: Error) => void }>;
  timer: NodeJS.Timeout;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * The connection to TWS: connects, reconnects with backoff, hands out order ids and matches
 * answers to requests.
 *
 * What it never does is send anything on its own after a reconnect. Each connection gets a new
 * library object and the old one is discarded with whatever it had queued, and `placeOrder`
 * throws unless the connection is up at that very moment.
 */
export class TwsLink {
  handlers: LinkHandlers = {};

  private readonly factory: IbApiFactory;
  private readonly host: string;
  private readonly port: number;
  private readonly clientId: number;
  private readonly reconnectMinMs: number;
  private readonly reconnectMaxMs: number;
  private readonly handshakeTimeoutMs: number;
  private readonly maxReqPerSec: number;
  private readonly backgroundGapMs: number;

  private api: IbApi | null = null;
  private ready = false;
  private stopped = true;
  private accounts: string[] = [];
  private serverLinkLost = false;
  /** Latest US equity market-data outage noticed on this connection (broken farm or competing session). */
  private marketDataIssue: MarketDataIssue | null = null;
  /** How many times TWS has said it lost IB's servers, on any connection, since the bridge started. */
  private serverOutageCount = 0;
  private displayGroups: number[] | null = null;
  /** Display group → the request id of its subscription on this connection. */
  private readonly groupSubscriptions = new Map<number, number>();
  /** Display group → what TWS last said it shows. */
  private readonly groupShows = new Map<number, string>();
  private readonly pending = new Map<number, Pending>();
  /** Request id → an open quote stream. Only streams of the current connection are ever in here. */
  private readonly streams = new Map<number, QuoteStream>();
  private positionsRead: PositionsRead | null = null;
  /** In-flight `syncOrders()` state: tracks open order ids and waits for both `openOrderEnd` and `execDetailsEnd`. */
  private sync: { execReqId: number; openIds: Set<number>; openDone: boolean; execDone: boolean } | null = null;
  /** What the bridge sends for itself, waiting its turn: see {@link inBackground}. */
  private backgroundQueue: Array<() => void> = [];
  private backgroundTimer: NodeJS.Timeout | null = null;

  private nextRequestId = REQUEST_ID_BASE;
  /** Only ever grows within one run of the bridge, so an order id is never used twice. */
  private nextOrderId = 0;

  private backoffMs: number;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private handshakeTimer: NodeJS.Timeout | null = null;
  private lastError: string | null = null;
  private announcedDownReason: string | null = null;

  constructor(options: LinkOptions) {
    this.factory = options.factory;
    this.host = options.host;
    this.port = options.port;
    this.clientId = options.clientId;
    this.reconnectMinMs = options.reconnectMinMs ?? 1000;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 30000;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 15000;
    this.maxReqPerSec = options.maxReqPerSec ?? 40;
    this.backgroundGapMs = options.backgroundGapMs ?? 150;
    this.backoffMs = this.reconnectMinMs;
  }

  /** Up means: socket connected and TWS has sent the next valid order id. */
  isReady(): boolean {
    return this.ready;
  }

  getAccounts(): string[] {
    return [...this.accounts];
  }

  /** True while TWS says it has lost IB's servers: an order sent now would sit in TWS and go out later. */
  /**
   * How many times TWS has said its connection to IB's servers was down. A fill that came in such
   * a time is heard of only when it is over: who needs to know that a fill was heard as it came
   * compares this count before and after.
   */
  serverOutages(): number {
    return this.serverOutageCount;
  }

  isServerLinkLost(): boolean {
    return this.serverLinkLost;
  }

  /** Non-null when TWS has reported broken US market data or a competing live session on this connection. */
  getMarketDataIssue(): MarketDataIssue | null {
    return this.marketDataIssue === null ? null : { ...this.marketDataIssue };
  }

  /** The display groups TWS listed for this connection, or null when it has not answered. */
  getDisplayGroups(): number[] | null {
    return this.displayGroups === null ? null : [...this.displayGroups];
  }

  /**
   * What each display group shows, by group number: the groups TWS listed, and any other the
   * bridge has subscribed to for `/focus`. Empty while not connected.
   */
  getDisplayGroupContents(): DisplayGroupContent[] {
    const ids = new Set<number>([...(this.displayGroups ?? []), ...this.groupSubscriptions.keys()]);
    return [...ids]
      .sort((a, b) => a - b)
      .map((id) => ({ id, contractInfo: this.groupShows.get(id) ?? null }));
  }

  /**
   * Queues something the bridge does for itself (learning what the display groups show). Such
   * tasks run one at a time with a gap between them and after them, and never at once: the
   * library sends at most 4 messages per 100 ms and queues the rest, so paced like this they
   * cannot hold up the messages of a click. They are dropped with the connection. Returns false
   * when there is no connection to queue for.
   */
  inBackground(task: () => void): boolean {
    if (this.api === null || !this.ready) return false;
    this.backgroundQueue.push(task);
    this.scheduleBackground();
    return true;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.drop("the bridge is stopping");
  }

  /** Ids below this were used earlier today (known from the log): they are never handed out again. */
  raiseOrderIdFloor(nextId: number): void {
    if (Number.isInteger(nextId)) this.nextOrderId = Math.max(this.nextOrderId, nextId);
  }

  /** Reserves `count` consecutive order ids and returns the first. */
  allocateOrderIds(count: number): number {
    this.requireApi();
    const first = this.nextOrderId;
    if (!Number.isInteger(first) || first < 1 || first + count >= REQUEST_ID_BASE) {
      throw new Error(`TWS gave an unusable next order id (${first})`);
    }
    this.nextOrderId = first + count;
    return first;
  }

  /** Sends one order now. Throws when the connection is not up; nothing is ever queued for later. */
  placeOrder(orderId: number, contract: Contract, order: Order): void {
    this.requireApi().placeOrder(orderId, contract, order);
  }

  /**
   * Changes an order TWS already has. On the wire it is the same message as placing one: the
   * whole order again under its own id, with the new price. Throws when the connection is not up.
   */
  modifyOrder(orderId: number, contract: Contract, order: Order): void {
    this.requireApi().placeOrder(orderId, contract, order);
  }

  cancelOrder(orderId: number): void {
    this.requireApi().cancelOrder(orderId);
  }

  /**
   * The positions of every account of this login, read fresh from TWS: the stream is started,
   * read up to its end marker and stopped again. Rejects after `timeoutMs` (the caller must then
   * not act on a guess). Reads only.
   */
  positions(timeoutMs: number): Promise<PositionRow[]> {
    const api = this.requireApi();
    return new Promise<PositionRow[]>((resolve, reject) => {
      if (this.positionsRead !== null) {
        this.positionsRead.waiters.push({ resolve, reject });
        return;
      }
      const timer = setTimeout(() => {
        const read = this.positionsRead;
        if (read === null) return;
        this.positionsRead = null;
        if (this.api === api) api.cancelPositions();
        const err = new TwsTimeoutError(`TWS did not report the positions within ${timeoutMs} ms`);
        for (const waiter of read.waiters) waiter.reject(err);
      }, timeoutMs);
      this.positionsRead = { rows: [], waiters: [{ resolve, reject }], timer };
      api.reqPositions();
    });
  }

  /**
   * The accounts' values under these tags, read once (`reqAccountSummary` of the group "All"; the
   * subscription is cancelled with the answer: TWS allows two at a time). Rejects on a TWS error or
   * after `timeoutMs`. A read.
   */
  accountValues(tags: string[], timeoutMs: number): Promise<AccountValue[]> {
    const api = this.requireApi();
    const reqId = this.takeRequestId();
    return new Promise<AccountValue[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        if (this.api === api) {
          try {
            api.cancelAccountSummary(reqId);
          } catch (err) {
            this.reportFailure("the cancel of an account summary", err);
          }
        }
        reject(new TwsTimeoutError(`TWS did not report the account's values within ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(reqId, { kind: "summary", items: [], resolve, reject, timer });
      api.reqAccountSummary(reqId, "All", tags.join(","));
    });
  }

  /** Asks TWS again for this client's open orders and today's fills. Reads only. */
  syncOrders(): void {
    const api = this.requireApi();
    const execReqId = this.takeRequestId();
    this.sync = { execReqId, openIds: new Set(), openDone: false, execDone: false };
    api.reqOpenOrders();
    // No clientId filter: fills on orders modified in TWS (or recovered after sleep/wake) can arrive
    // without our clientId, and Bridge.onExecution ignores any orderId not on its book.
    api.reqExecutions(execReqId, {});
  }

  /** All contracts TWS knows for this description; rejects on a TWS error or after `timeoutMs`. */
  contractDetails(contract: Contract, timeoutMs: number): Promise<ContractDetails[]> {
    const api = this.requireApi();
    const reqId = this.takeRequestId();
    return new Promise<ContractDetails[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new TwsTimeoutError(`TWS did not answer the contract lookup within ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(reqId, { kind: "contract", items: [], resolve, reject, timer });
      api.reqContractDetails(reqId, contract);
    });
  }

  /**
   * One market-data snapshot; resolves with the real-time ask, or null when none came in time.
   * `snapshot` is true and `regulatorySnapshot` is always false: the regulatory one costs money
   * per request.
   */
  askSnapshot(contract: Contract, timeoutMs: number): Promise<number | null> {
    return this.quoteSnapshot(contract, timeoutMs, TICK_ASK);
  }

  /** The same snapshot, read for its real-time bid. */
  bidSnapshot(contract: Contract, timeoutMs: number): Promise<number | null> {
    return this.quoteSnapshot(contract, timeoutMs, TICK_BID);
  }

  /**
   * The one-minute candles of trades for the `duration` up to `endMs` (TWS's own words for a span:
   * "3600 S", "2 D" = the last two trading days), every session (pre-market and
   * after hours too), oldest first. A read of TWS's price history: no market-data line is held and
   * nothing is charged. Rejects on a TWS error (no data, pacing, no permission) or after `timeoutMs`.
   */
  candles(contract: Contract, endMs: number, duration: string, timeoutMs: number, barSize: BarSizeSetting = BarSizeSetting.MINUTES_ONE): Promise<Candle[]> {
    const api = this.requireApi();
    const reqId = this.takeRequestId();
    // "yyyymmdd-hh:mm:ss" is read by TWS as UTC: no time zone of the login to guess at.
    const end = new Date(endMs).toISOString().slice(0, 19).replaceAll("-", "").replace("T", "-");
    return new Promise<Candle[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        if (this.api === api) {
          try {
            api.cancelHistoricalData(reqId);
          } catch (err) {
            this.reportFailure("the cancel of a candle request", err);
          }
        }
        reject(new TwsTimeoutError(`TWS did not answer the candle request within ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(reqId, { kind: "candles", items: [], resolve, reject, timer });
      api.reqHistoricalData(reqId, contract, end, duration, barSize, WhatToShow.TRADES, 0, 2, false);
    });
  }

  /**
   * One side of a stock's quote, read fresh. TWS answers a quote request at once with the price it
   * has kept from the last time the stock was asked for, which can be seconds or minutes old (in the
   * helper's own log of 177 reads the first ask was not the settled one in 135, and over 3% from it
   * in 47; on 2026-12-11 a second quick order was priced from the ask of sixteen seconds before, 28%
   * under the market); the live price follows. So a plain stream is opened, the first price of that
   * side is waited for (null when none comes within `timeoutMs`), and for `settleMs` after it a
   * newer one takes its place: what is returned is the last heard. The stream is closed again.
   * Rejects when TWS refuses the stream.
   */
  freshQuote(contract: Contract, side: "ask" | "bid", timeoutMs: number, settleMs: number): Promise<{ price: number; first: number; ticks: number } | null> {
    return new Promise((resolve, reject) => {
      let price: number | null = null;
      let first: number | null = null;
      let ticks = 0;
      let id: number | null = null;
      let done = false;
      let settle: NodeJS.Timeout | null = null;
      const end = (): void => {
        done = true;
        clearTimeout(timer);
        if (settle !== null) clearTimeout(settle);
        if (id !== null) this.unwatchQuotes(id);
      };
      const finish = (): void => {
        if (done) return;
        end();
        resolve(price === null || first === null ? null : { price, first, ticks });
      };
      const timer = setTimeout(finish, timeoutMs);
      try {
        id = this.watchQuotes(contract, {
          onPrice: (field, value) => {
            if (done || field !== side) return;
            price = value;
            ticks += 1;
            if (first === null) {
              first = value;
              // With no settle time the first price is the answer, there and then.
              if (settleMs <= 0) finish();
              else settle = setTimeout(finish, settleMs);
            }
          },
          onError: (code, message) => {
            if (done) return;
            end();
            reject(new TwsRequestError(code, message));
          },
        });
        // An answer that came at once has finished before the id was known: that stream is ended here.
        if (done) this.unwatchQuotes(id);
      } catch (err) {
        end();
        reject(err);
      }
    });
  }

  private quoteSnapshot(contract: Contract, timeoutMs: number, field: number): Promise<number | null> {
    const api = this.requireApi();
    const reqId = this.takeRequestId();
    return new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        if (this.api === api) api.cancelMktData(reqId);
        resolve(null);
      }, timeoutMs);
      this.pending.set(reqId, { kind: "snapshot", field, resolve, reject, timer });
      api.reqMktData(reqId, contract, "", true, false);
    });
  }

  /**
   * Starts a real-time quote stream for a contract and returns its request id. The listener hears
   * the real-time bid, ask and last trade, each time TWS sends one; never a delayed price, and
   * never "no quote" (TWS sends -1 or 0 for that). It is a plain stream: no snapshot, and never the
   * regulatory snapshot, which costs money per request. Throws when TWS is not connected.
   *
   * The stream lives as long as this connection. When the connection drops, every stream is
   * forgotten without a word to its listener (TWS ends them with the socket): the caller asks
   * again once the link is up, as nothing is ever re-sent on its own after a reconnect.
   */
  watchQuotes(contract: Contract, listener: QuoteListener): number {
    const api = this.requireApi();
    const reqId = this.takeRequestId();
    // Known before it is asked for, so an answer that comes at once still finds its listener.
    this.streams.set(reqId, { listener, api });
    try {
      api.reqMktData(reqId, contract, "", false, false);
    } catch (err) {
      this.streams.delete(reqId);
      throw err;
    }
    return reqId;
  }

  /**
   * Ends a quote stream. The cancel goes to TWS only for a stream of the current connection: one
   * of an earlier connection ended with it. An unknown id, or no connection, does nothing; it
   * never throws.
   */
  unwatchQuotes(requestId: number): void {
    const stream = this.streams.get(requestId);
    if (stream === undefined) return;
    this.streams.delete(requestId);
    if (this.api !== stream.api || !this.ready) return;
    try {
      stream.api.cancelMktData(requestId);
    } catch (err) {
      this.reportFailure("the cancel of a quote stream", err);
    }
  }

  /**
   * Makes the TWS windows linked to `group` show a contract. The group is subscribed to once per
   * connection; every later call only sends the update.
   */
  focus(group: number, conid: number): FocusSent {
    const api = this.requireApi();
    const requestId = this.subscribeToGroup(group);
    const contractInfo = `${conid}@SMART`;
    api.updateDisplayGroup(requestId, contractInfo);
    return { requestId, contractInfo };
  }

  /** Subscribes to a display group unless this connection already has, and returns its request id. */
  private subscribeToGroup(group: number): number {
    const api = this.requireApi();
    let reqId = this.groupSubscriptions.get(group);
    if (reqId === undefined) {
      reqId = this.takeRequestId();
      this.groupSubscriptions.set(group, reqId);
      api.subscribeToGroupEvents(reqId, group);
    }
    return reqId;
  }

  private scheduleBackground(): void {
    if (this.backgroundTimer !== null) return;
    this.backgroundTimer = setTimeout(() => {
      this.backgroundTimer = null;
      const task = this.backgroundQueue.shift();
      if (task === undefined || this.api === null || !this.ready) {
        this.backgroundQueue = [];
        return;
      }
      try {
        task();
      } catch (err) {
        this.reportFailure("background task", err);
      }
      // The gap is kept after the last task as well, so the next one queued still waits.
      this.scheduleBackground();
    }, this.backgroundGapMs);
  }

  /** A failure in the bridge's own handling of an event: said, never thrown into the socket. */
  private reportFailure(where: string, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    try {
      this.handlers.onNote?.("internal_error", { where, message });
    } catch {
      // The log itself failed: the console line below is all that is left.
    }
    console.error(`tws-bridge: error while handling ${where}:`, err);
  }

  private requireApi(): IbApi {
    if (this.api === null || !this.ready) throw new NotConnectedError();
    return this.api;
  }

  private takeRequestId(): number {
    const id = this.nextRequestId;
    this.nextRequestId += 1;
    return id;
  }

  private open(): void {
    if (this.stopped || this.api !== null) return;
    const api = this.factory({
      host: this.host,
      port: this.port,
      clientId: this.clientId,
      maxReqPerSec: this.maxReqPerSec,
    });
    this.api = api;
    this.ready = false;
    this.lastError = null;
    this.attach(api);
    this.handshakeTimer = setTimeout(() => {
      if (this.api === api && !this.ready) {
        this.lastError ??= `TWS did not finish the API handshake within ${this.handshakeTimeoutMs} ms`;
        this.drop("handshake timeout");
      }
    }, this.handshakeTimeoutMs);
    api.connect(this.clientId);
  }

  private attach(api: IbApi): void {
    // Events of an object that is no longer the current connection are dropped. A listener that
    // throws is reported and goes no further: the library calls listeners from its socket
    // handler, where an exception would lose the other events of that read and end the process.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const on = (event: string, listener: (...args: any[]) => void): void => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      api.on(event, (...args: any[]) => {
        if (this.api !== api) return;
        try {
          listener(...args);
        } catch (err) {
          this.reportFailure(`the ${event} event`, err);
        }
      });
    };

    on(EventName.nextValidId, (orderId: number) => {
      if (!Number.isInteger(orderId) || orderId < 1) return;
      this.nextOrderId = Math.max(this.nextOrderId, orderId);
      if (this.ready) return;
      this.ready = true;
      this.backoffMs = this.reconnectMinMs;
      this.announcedDownReason = null;
      if (this.handshakeTimer !== null) {
        clearTimeout(this.handshakeTimer);
        this.handshakeTimer = null;
      }
      api.queryDisplayGroups(this.takeRequestId());
      this.handlers.onUp?.({ accounts: this.getAccounts(), nextValidId: this.nextOrderId });
    });

    on(EventName.managedAccounts, (list: string) => {
      this.accounts = String(list)
        .split(",")
        .map((account) => account.trim())
        .filter((account) => account !== "");
      this.handlers.onAccounts?.(this.getAccounts());
    });

    on(EventName.disconnected, () => {
      this.drop("TWS closed the connection");
    });

    on(EventName.error, (err: Error, code: number, reqId: number) => {
      this.onError(err, code, reqId);
    });

    on(EventName.info, (message: string, code: number) => {
      let back = false;
      if (CODE_SERVER_LINK_LOST.includes(code)) {
        this.serverLinkLost = true;
        this.serverOutageCount += 1;
      } else if (CODE_SERVER_LINK_BACK.includes(code)) {
        back = this.serverLinkLost;
        this.serverLinkLost = false;
      } else if (isCompetingSessionError(code, message)) {
        this.marketDataIssue = { code, message };
      } else if (code === CODE_MARKET_DATA_BROKEN && isUsEquityMarketFarm(message)) {
        this.marketDataIssue = { code, message };
      } else if (code === CODE_HMDS_BROKEN && isUsHmdsFarm(message)) {
        if (this.marketDataIssue === null) this.marketDataIssue = { code, message };
      } else if (code === CODE_MARKET_DATA_OK && isUsEquityMarketFarm(message)) {
        if (this.marketDataIssue !== null && (this.marketDataIssue.code === CODE_MARKET_DATA_BROKEN || this.marketDataIssue.code === CODE_HMDS_BROKEN)) {
          this.marketDataIssue = null;
        }
      } else if (code === CODE_HMDS_OK && isUsHmdsFarm(message)) {
        if (this.marketDataIssue !== null && this.marketDataIssue.code === CODE_HMDS_BROKEN) {
          this.marketDataIssue = null;
        }
      }
      if (!QUIET_INFO_CODES.has(code)) this.handlers.onNote?.("tws_notice", { code, message });
      if (back && this.ready) this.handlers.onServerLinkBack?.();
    });

    on(EventName.contractDetails, (reqId: number, details: ContractDetails) => {
      const pending = this.pending.get(reqId);
      if (pending?.kind === "contract") pending.items.push(details);
    });

    on(EventName.contractDetailsEnd, (reqId: number) => {
      const pending = this.pending.get(reqId);
      if (pending?.kind !== "contract") return;
      this.settle(reqId);
      pending.resolve(pending.items);
    });

    on(EventName.accountSummary, (reqId: number, account: string, tag: string, value: string, currency: string) => {
      const pending = this.pending.get(reqId);
      if (pending?.kind !== "summary") return;
      pending.items.push({ account: String(account), tag: String(tag), value: String(value), currency: String(currency ?? "") });
    });

    on(EventName.accountSummaryEnd, (reqId: number) => {
      const pending = this.pending.get(reqId);
      if (pending?.kind !== "summary") return;
      this.settle(reqId);
      // Only the one reading was wanted: the stream of later changes is switched off again.
      try {
        api.cancelAccountSummary(reqId);
      } catch (err) {
        this.reportFailure("the cancel of an account summary", err);
      }
      pending.resolve(pending.items);
    });

    on(EventName.tickPrice, (reqId: number, field: number, value: number) => {
      // A stream's listener is called from inside this wrapper: one that throws is reported and
      // its stream stays open for the next tick.
      const stream = this.streams.get(reqId);
      if (stream !== undefined) {
        const name = STREAM_FIELDS.get(field);
        if (name === undefined || !Number.isFinite(value) || value <= 0) return;
        this.marketDataIssue = null;
        stream.listener.onPrice(name, value);
        return;
      }
      const pending = this.pending.get(reqId);
      if (pending?.kind !== "snapshot" || field !== pending.field) return;
      if (!Number.isFinite(value) || value <= 0) return;
      this.marketDataIssue = null;
      this.settle(reqId);
      pending.resolve(value);
    });

    on(
      EventName.historicalData,
      (reqId: number, time: string, open: number, high: number, low: number, close: number, volume: number, count: number) => {
        const pending = this.pending.get(reqId);
        if (pending?.kind !== "candles") return;
        // The last event of an answer carries no bar: its time reads "finished-<from>-<to>".
        if (String(time).startsWith("finished")) {
          this.settle(reqId);
          pending.resolve(pending.items);
          return;
        }
        const t = parseHistoricalBarTime(time);
        if (t === null || ![open, high, low, close].every((x) => Number.isFinite(x)) || close <= 0) return;
        pending.items.push({ t, o: open, h: high, l: low, c: close, v: Number.isFinite(volume) && volume > 0 ? volume : 0, n: Number.isFinite(count) && count > 0 ? count : 0 });
      },
    );

    on(EventName.tickSnapshotEnd, (reqId: number) => {
      const pending = this.pending.get(reqId);
      if (pending?.kind !== "snapshot") return;
      this.settle(reqId);
      pending.resolve(null);
    });

    on(
      EventName.orderStatus,
      (
        orderId: number,
        status: string,
        filled: number,
        remaining: number,
        avgFillPrice: number,
        _permId?: number,
        _parentId?: number,
        _lastFillPrice?: number,
        _clientId?: number,
        whyHeld?: string,
      ) => {
        const held = typeof whyHeld === "string" && whyHeld.trim() !== "" ? whyHeld.trim() : null;
        this.handlers.onOrderStatus?.({
          orderId,
          status: String(status),
          filled,
          remaining,
          avgFillPrice,
          ...(held !== null ? { whyHeld: held } : {}),
        });
      },
    );

    on(EventName.execDetails, (_reqId: number, _contract: Contract, execution: Execution) => {
      const { orderId, execId, shares, price } = execution;
      if (orderId === undefined || !execId || shares === undefined || price === undefined) return;
      this.handlers.onExecution?.({
        orderId,
        execId,
        shares,
        price,
        cumQty: execution.cumQty ?? null,
        avgPrice: execution.avgPrice ?? null,
        time: execution.time ?? null,
      });
    });

    on(EventName.execDetailsEnd, (reqId: number) => {
      if (this.sync === null || this.sync.execReqId !== reqId) return;
      this.sync.execDone = true;
      this.finishSyncIfDone();
    });

    on(EventName.openOrder, (orderId: number, _contract: Contract, order: Order) => {
      if (!Number.isInteger(orderId) || orderId < 1) return;
      // An order of another API client (or one typed into TWS) can carry any id: not ours.
      if (order?.clientId !== undefined && order.clientId !== this.clientId) return;
      if (this.sync !== null) this.sync.openIds.add(orderId);
      this.handlers.onOpenOrder?.({
        orderId,
        action: typeof order?.action === "string" ? order.action : null,
        totalQuantity: finiteOrNull(order?.totalQuantity),
        lmtPrice: finiteOrNull(order?.lmtPrice),
        auxPrice: finiteOrNull(order?.auxPrice),
      });
    });

    on(EventName.openOrderEnd, () => {
      if (this.sync === null) return;
      this.sync.openDone = true;
      this.finishSyncIfDone();
    });

    on(EventName.position, (account: string, contract: Contract, pos: number) => {
      const read = this.positionsRead;
      const conid = contract?.conId;
      if (read === null || conid === undefined || !Number.isInteger(conid)) return;
      // A line without a usable number is kept as "not a number": the reader refuses on it
      // instead of taking the position for whatever the other lines say.
      read.rows.push({ account: String(account), conid, position: typeof pos === "number" ? pos : Number.NaN });
    });

    on(EventName.positionEnd, () => {
      const read = this.positionsRead;
      if (read === null) return;
      this.positionsRead = null;
      clearTimeout(read.timer);
      // Only the one reading was wanted: the stream of later changes is switched off again.
      api.cancelPositions();
      for (const waiter of read.waiters) waiter.resolve([...read.rows]);
    });

    on(EventName.displayGroupList, (_reqId: number, groups: string) => {
      const listed = [
        ...new Set(
          String(groups)
            .split("|")
            .map((group) => Number(group))
            .filter((group) => Number.isInteger(group) && group > 0),
        ),
      ];
      this.displayGroups = listed;
      this.handlers.onNote?.("display_groups", { groups: listed });
      // Subscribing to a group is how TWS tells what the group shows, now and on every change.
      // One group at a time, in the background; the one `/focus` uses may be subscribed already.
      for (const group of listed) {
        this.inBackground(() => {
          this.subscribeToGroup(group);
        });
      }
      this.handlers.onDisplayGroups?.([...listed]);
    });

    on(EventName.displayGroupUpdated, (reqId: number, contractInfo: string) => {
      for (const [group, subscriptionId] of this.groupSubscriptions) {
        if (subscriptionId !== reqId) continue;
        const raw = String(contractInfo);
        const shows = raw.trim().slice(0, 64);
        this.groupShows.set(group, shows);
        this.handlers.onDisplayGroupShows?.(group, shows, { raw, requestId: reqId });
        return;
      }
      // Under an id that is no subscription of this connection: said, so the log can show it.
      this.handlers.onNote?.("display_group_unknown", { request_id: reqId, contract_info: String(contractInfo).slice(0, 256) });
    });
  }

  private finishSyncIfDone(): void {
    if (this.sync === null || !this.sync.openDone || !this.sync.execDone) return;
    const openIds = this.sync.openIds;
    this.sync = null;
    this.handlers.onSyncEnd?.(openIds);
  }

  private onError(err: Error, code: number, reqId: number): void {
    const message = err instanceof Error ? err.message : String(err);
    if (isCompetingSessionError(code, message)) {
      this.marketDataIssue = { code, message };
    }

    if (reqId === undefined || reqId === null || reqId < 0) {
      // About the connection itself (refused, client id in use, ...). `disconnected` follows.
      this.lastError = `${message} (code ${code})`;
      return;
    }

    if (reqId >= REQUEST_ID_BASE) {
      const nonFatal = isNonFatalError(code, err);
      const pending = this.pending.get(reqId);
      if (pending !== undefined) {
        if (nonFatal) return;
        this.settle(reqId);
        pending.reject(new TwsRequestError(code, message));
        return;
      }
      const stream = this.streams.get(reqId);
      if (stream !== undefined) {
        // A warning ("part of the data is not subscribed" and the like) leaves the stream as it is.
        if (nonFatal) return;
        this.streams.delete(reqId);
        try {
          stream.listener.onError?.(code, message);
        } finally {
          // Said even when the listener throws: the log keeps that the stream is over.
          this.handlers.onNote?.("quote_stream_error", { request_id: reqId, code, message });
        }
        return;
      }
      for (const [group, subscriptionId] of this.groupSubscriptions) {
        if (subscriptionId === reqId) {
          this.handlers.onNote?.("display_group_error", { group, code, message });
          return;
        }
      }
      // An answer to a request that already timed out or finished: nothing waits for it.
      return;
    }

    this.handlers.onOrderMessage?.({ orderId: reqId, code, message, nonFatal: isNonFatalError(code, err) });
  }

  private settle(reqId: number): void {
    const pending = this.pending.get(reqId);
    if (pending === undefined) return;
    clearTimeout(pending.timer);
    this.pending.delete(reqId);
  }

  /** Ends the current connection for good and, unless stopping, schedules a new one. */
  private drop(fallbackReason: string): void {
    const api = this.api;
    if (this.handshakeTimer !== null) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
    if (api !== null) {
      this.api = null;
      api.removeAllListeners();
      try {
        api.disconnect();
      } catch {
        // Already closed.
      }
    }

    const wasReady = this.ready;
    this.ready = false;
    this.accounts = [];
    this.serverLinkLost = false;
    this.marketDataIssue = null;
    this.displayGroups = null;
    this.groupSubscriptions.clear();
    this.groupShows.clear();
    this.backgroundQueue = [];
    if (this.backgroundTimer !== null) {
      clearTimeout(this.backgroundTimer);
      this.backgroundTimer = null;
    }

    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new NotConnectedError("the TWS connection dropped"));
    }
    this.pending.clear();
    // TWS ends a connection's streams with it. Their listeners are not told: whoever wants the
    // quotes again asks once the link is up (see watchQuotes).
    this.streams.clear();
    this.sync = null;
    const read = this.positionsRead;
    if (read !== null) {
      this.positionsRead = null;
      clearTimeout(read.timer);
      for (const waiter of read.waiters) waiter.reject(new NotConnectedError("the TWS connection dropped"));
    }

    const reason = this.lastError ?? fallbackReason;
    this.lastError = null;
    if (api === null) return;

    // A TWS that stays closed fails the same way every few seconds: say it once.
    if (!this.stopped && (wasReady || reason !== this.announcedDownReason)) {
      this.announcedDownReason = reason;
      this.handlers.onDown?.(reason);
    }

    if (this.stopped) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, this.reconnectMaxMs);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }
}
