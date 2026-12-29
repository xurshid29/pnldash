import express, { Router } from 'express';
import { timingSafeEqual } from 'crypto';
import { sql } from 'kysely';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth.js';
import { getDb } from '../db/index.js';
import { poller } from '../services/poller.js';
import { nasdaqTickerSet } from '../services/edgar.js';
import { authService } from '../services/auth.js';
import { addFeedClient, FEED, feedClientCount } from '../services/tv-feed.js';
import {
  DEFAULT_ANNOUNCED, isWeak, momentumRuleText, parseStageList, parseTvMessage, pastCap, readStoredRules, readStoredStages, storedStages, TV_STAGE_ORDER,
  TvSetupGate, type TvAlertRules, type TvSetupSignal,
} from '../services/tv-setups.js';
import { SQZ_TF_STR, sqzScanner } from '../services/sqz-scanner.js';

// TradingView ↔ dashboard bridge for the 📐 VWAP setup (services/tv-setups.ts).
const router = Router();
const gate = new TvSetupGate();

// The ⚙ menu's 📐 stage switches (2026-10-06): which stages are announced —
// phone and dashboard alike. One global row in app_settings, like the
// screener config, because the gate and Telegram are global. Loaded once,
// before the first webhook or settings read; never rejects (defaults stay).
// Stored as { announced, known } since 2026-11-13, so a stage that gets its own switch later can
// start with the value of the switch it rode (BAND, from EMA); an older plain list is still read.
// A saved stage that a script removed since (2026-11-22: RSI, DIP, MACD, BASIS) is dropped
// (readStoredStages).
// 2026-11-15: a second row, `tv_alert_rules` — the menu's rules beside the switches (so far one:
// EMA / BAND / BOUNCE on Momentum names only, on by default). Missing = the defaults.
// v47 (2026-11-25): TURN has a switch of its own, on unless a saved list knows it and leaves it
// off; the Momentum-names rule governs it too.
// v48 (2026-11-26): the same for POP and for BACK, two switches of their own.
// 2026-11-27: the Momentum-names rule has one exception, which is not a setting: a POP or a BACK
// that is not weak and reads a volume of TV_SETUP.pp_free_vol (10×) or more is announced off the
// list too, with the rule on or off (tv-setups.ts popFreeOfList). The rule's line in the log says so.
const STAGES_KEY = 'tv_alert_stages';
const RULES_KEY = 'tv_alert_rules';
let settingsLoad: Promise<void> | null = null;
function loadSettings(): Promise<void> {
  settingsLoad ??= getDb()
    .selectFrom('app_settings').select(['key', 'value']).where('key', 'in', [STAGES_KEY, RULES_KEY])
    .execute()
    .then((rows) => {
      const row = rows.find((r) => r.key === STAGES_KEY);
      const stages = row ? readStoredStages(row.value) : null;
      if (stages) gate.setAnnounced(stages);
      console.log(`[tv-setup] announced stages: ${gate.announcedStages().join(', ') || 'none'}${stages ? '' : ' (default)'}`);
      const rulesRow = rows.find((r) => r.key === RULES_KEY);
      gate.setEmaMomentumOnly(readStoredRules(rulesRow?.value).ema_momo_only);
      console.log(`[tv-setup] EMA / BAND / BOUNCE / TURN / POP / BACK: ${momentumRuleText(gate.emaMomentumOnly())}${rulesRow ? '' : ' (default)'}`);
    })
    .catch((err) => {
      console.error('[tv-setup] stage settings load failed (defaults in use):', err instanceof Error ? err.message : err);
    });
  return settingsLoad;
}

function keyMatches(given: string, secret: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export type IngestTvSetupResult =
  | { status: 'flood' }
  | { status: 'duplicate' }
  | { status: 'delivered'; id: string; notified: boolean };

/**
 * Shared ingestion path for TradingView webhooks (`source = 'tv'`) and server-side
 * scanners such as `SqzScanner` (`source = 'scan'`). Routes both through the same
 * `TvSetupGate`, `app_settings` stage switches, and `poller.deliverTvSetup`, with
 * two-way bar-level deduplication for `sqz`.
 */
export async function ingestTvSetup(
  sig: TvSetupSignal,
  source: 'tv' | 'scan' = 'tv',
): Promise<IngestTvSetupResult> {
  await loadSettings();
  const nowSec = Math.floor(Date.now() / 1000);

  if (source === 'tv') {
    if (sig.stage === 'sqz') {
      // Bar-level two-way dedup with `sqzScanner` applies only to its own 15m timeframe;
      // higher-TF TV alerts (1h / 2h / 4h / D) must never be dropped by a 15m scan or vice versa.
      if ((sig.candle_tf ?? sig.tf) === SQZ_TF_STR) {
        if (sqzScanner.wasEmittedForBar(sig.ticker, nowSec)) {
          sqzScanner.noteTvWatched(sig.ticker, nowSec);
          return { status: 'duplicate' };
        }
        sqzScanner.noteExternalSqz(sig.ticker, nowSec);
      }
    } else {
      // Any TradingView webhook on a ticker proves TV is watching it — let TV own SQZ too.
      sqzScanner.noteTvWatched(sig.ticker, nowSec);
    }
  }

  // v16: a PULLBACK past the cap still pings for a B+-or-better Momentum ticker
  // (a v21 CROSS past its cap doesn't).
  const capped = pastCap(sig);
  const capExempt = capped && sig.stage === 'pullback' && poller.tvCapExempt(sig.ticker);
  // A CROSS / RETEST pings only for a ticker on our Momentum list (or a fresh runner); an EMA
  // cross, a band cross, a BOUNCE, (v47) a TURN or (v48) a POP / BACK only for one on the list (the
  // ⚙ rule, 2026-11-15). 2026-11-27: a POP / BACK that is not weak and reads a volume of
  // TV_SETUP.pp_free_vol or more pings off the list too, whatever the rule says (the gate decides).
  const onMomentum = poller.tvOnMomentum(sig.ticker);
  const verdict = gate.admit(sig, Math.floor(Date.now() / 1000), capExempt, onMomentum);
  if (verdict === 'flood') {
    console.warn(`[tv-setup] flood guard — dropped ${sig.stage} ${sig.ticker}`);
    return { status: 'flood' };
  }
  if (verdict === 'drop') return { status: 'duplicate' };
  // A quiet CROSS / RETEST that isn't muted or capped is off our Momentum list (under vb_fresh_gain).
  // v36: an EMA cross the script's filter calls weak is quiet for that (v37: and its BOUNCE).
  // v47: a quiet TURN is muted, capped (`turn N` past tn_cap) or off the list, in that order.
  // v48: a quiet POP or BACK the same (`pop N` / `back N` past pp_cap).
  // v49: a POP the script's volume test calls weak is quiet for that, and the BACK after it
  // (isWeak: the EMA family's stages and these two; a TURN has no weak notion).
  // 2026-11-27: a POP / BACK with enough volume is announced off the list, so it is never quiet
  // for the list. A quiet one that reaches "offlist" here is off the list with no reading or a
  // reading under the floor (and, with the rule unticked, a day high under +30%): still "offlist".
  const why = verdict !== 'quiet' ? undefined
    : !gate.announces(sig.stage) ? 'muted'
      : isWeak(sig) ? 'weak'
        : capped && !capExempt ? 'capped' : 'offlist';
  const alert = poller.deliverTvSetup(sig, verdict, why, capExempt);
  return { status: 'delivered', id: alert.id, notified: verdict === 'notify' };
}

// POST /api/tv/webhook?key=<TV_WEBHOOK_SECRET>[&dry=1] — the TradingView alert
// webhook. TradingView can't send auth headers, so the shared secret rides in
// the URL saved in the alert. The body is the alert message: text/plain for
// the Pine script's alert() text, application/json when the message is JSON
// (the global JSON parser has already turned that into an object). TradingView
// waits ~3s for an answer, so delivery (DB row, SSE, Telegram) is fire-and-
// forget behind an immediate reply. dry=1 parses and echoes without delivering.
router.post('/webhook', express.text({ type: () => true, limit: '16kb' }), async (req, res) => {
  const secret = process.env.TV_WEBHOOK_SECRET;
  if (!secret) return res.status(503).json({ error: 'TradingView webhook disabled (TV_WEBHOOK_SECRET unset)' });
  const key = typeof req.query.key === 'string' ? req.query.key : '';
  if (!keyMatches(key, secret)) return res.status(401).json({ error: 'Invalid key' });

  const sig = parseTvMessage(req.body);
  if (!sig) {
    const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? null);
    console.warn(`[tv-setup] unrecognised webhook message: ${raw.slice(0, 200)}`);
    return res.status(400).json({ error: 'Unrecognised alert message' });
  }
  if (req.query.dry === '1') return res.json({ data: { dry_run: true, signal: sig } });

  // Express 4 doesn't catch errors thrown after an await — answer them here.
  try {
    const result = await ingestTvSetup(sig, 'tv');
    if (result.status === 'flood') return res.status(429).json({ error: 'Too many alerts' });
    if (result.status === 'duplicate') return res.json({ data: { duplicate: true } });
    res.json({ data: { id: result.id, notified: result.notified } });
  } catch (err) {
    console.error(`[tv-setup] delivery failed for ${sig.stage} ${sig.ticker}:`, err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'Delivery failed' });
  }
});

// POST /api/tv/feed-token — a token for the read-only setup feed below, asked for by a logged-in
// dashboard user (auth.ts generateFeedToken): 30 days, no user in it, good for GET /api/tv/feed
// alone. There is no list to revoke one from: changing JWT_SECRET ends them, and every login too.
router.post('/feed-token', authMiddleware, (_req, res) => {
  res.json({ data: authService.generateFeedToken() });
});

// GET /api/tv/feed[?since=<ISO>] — the read-only 📐 setup feed (services/tv-feed.ts): an SSE
// stream of every setup the webhook delivers, announced, quiet or logged, after a replay of the
// ones after `since` (none given = the last 2 minutes; at most the last 10). The feed token rides
// in `Authorization: Bearer …`, or in ?token= for curl. Like the webhook, the route checks its own
// credential and is not behind authMiddleware: a login token is refused here (verifyFeedToken),
// and a feed token everywhere else (verifyToken).
const feedQuerySchema = z.object({
  since: z.string().datetime({ offset: true }).refine((s) => Number.isFinite(Date.parse(s))).optional(),
});
router.get('/feed', (req, res) => {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7)
    : typeof req.query.token === 'string' ? req.query.token : '';
  if (!token) return res.status(401).json({ error: 'Missing feed token' });
  try {
    authService.verifyFeedToken(token);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired feed token' });
  }
  const parsed = feedQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'since must be an ISO time, e.g. 2026-11-28T14:30:00Z' });
  if (feedClientCount() >= FEED.max_clients) return res.status(503).json({ error: 'Too many feed clients' });
  const remove = addFeedClient(res, parsed.data.since ? Date.parse(parsed.data.since) : null);
  req.on('close', remove);
});

// GET /api/tv/settings — the 📐 stage switches: which stages are announced
// (Telegram + dashboard toast/sound/notification). Off = quiet: still stored,
// graded and shown in the 📐 sidebar.
// `ema_momo_only` (2026-11-15): the menu's rule — an EMA cross, a band cross, a BOUNCE, (v47) a
// TURN or (v48) a POP / BACK announces on Momentum names only (true, the default), or also off the
// list with a +30% day high (false). 2026-11-27: either way, a POP / BACK that is not weak and
// reads a volume of TV_SETUP.pp_free_vol (10×) or more is announced off the list too. That floor
// is the server's constant, not a setting: the response carries the rule's switch and no words
// for it, so there is no description here to extend (the ⚙ menu's label is the dashboard's).
const settingsBody = () => ({
  announced: gate.announcedStages(), stages: TV_STAGE_ORDER, defaults: DEFAULT_ANNOUNCED, ema_momo_only: gate.emaMomentumOnly(),
});
router.get('/settings', authMiddleware, async (_req, res) => {
  await loadSettings();
  res.json({ data: settingsBody() });
});

async function saveSetting(key: string, value: string): Promise<void> {
  await getDb()
    .insertInto('app_settings')
    .values({ key, value, updated_at: new Date() })
    .onConflict((oc) => oc.column('key').doUpdateSet({ value, updated_at: new Date() }))
    .execute();
}

// PUT /api/tv/settings { announced?: ["pullback", "cross", …], ema_momo_only?: boolean } — global,
// like the screener config; either field alone changes only that one. Takes effect on the next
// webhook; persisted for restarts.
const settingsSchema = z.object({
  announced: z.array(z.enum(TV_STAGE_ORDER as [string, ...string[]])).optional(),
  ema_momo_only: z.boolean().optional(),
}).refine((b) => b.announced !== undefined || b.ema_momo_only !== undefined);
router.put('/settings', authMiddleware, async (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'send announced (a list of stages) and / or ema_momo_only (true or false)' });
  await loadSettings();   // so a late first load can't overwrite this change
  try {
    if (parsed.data.announced !== undefined) {
      const stages = parseStageList(parsed.data.announced) ?? [];
      await saveSetting(STAGES_KEY, JSON.stringify(storedStages(stages)));
      gate.setAnnounced(stages);
      console.log(`[tv-setup] announced stages set to: ${stages.join(', ') || 'none'}`);
    }
    if (parsed.data.ema_momo_only !== undefined) {
      const rules: TvAlertRules = { ema_momo_only: parsed.data.ema_momo_only };
      await saveSetting(RULES_KEY, JSON.stringify(rules));
      gate.setEmaMomentumOnly(rules.ema_momo_only);
      console.log(`[tv-setup] EMA / BAND / BOUNCE / TURN / POP / BACK set to: ${momentumRuleText(rules.ema_momo_only)}`);
    }
  } catch (err) {
    console.error('[tv-setup] alert settings save failed:', err instanceof Error ? err.message : err);
    return res.status(500).json({ error: 'Could not save the alert settings' });
  }
  res.json({ data: settingsBody() });
});

// GET /api/tv/watchlist[?days=90&min_chg=30&recent_days=5&recent_min_chg=20] —
// the symbols for the TradingView watchlist the 📐 alerts run on, today's
// Momentum names first, then:
//   - every name that ran ≥ min_chg % on our screen in the last `days` days —
//     repeat runners (operator, 2026-10-12: "too many tickers repeat their big
//     moves once a several days"). Of the +30% days since mid-August, a list
//     built the night before held 64% at 30 days, 80% at 90 days;
//   - every name ≥ recent_min_chg % in the last `recent_days` calendar days
//     (≈ 3 sessions — the script's own gainer rule: +20% in the last 3
//     sessions), so second-day names are on an overnight download too.
// With today's names that's capped at 900 symbols (100 slots of headroom under
// TradingView's 1,000-per-list ceiling so intraday Copy additions are never
// dropped). Historical runners (screener_ticker_days) are cached 10 min; today's
// Momentum names are always read fresh (live poller + today's screener_results)
// so Download .txt / Copy list never miss a newly appeared stock.
const WATCHLIST_TTL_MS = 10 * 60_000;
const WATCHLIST_MAX = 900;
const historyCache = new Map<string, { at: number; tickers: string[] }>();

function etToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date());
}

// Add the complete ET days missing from screener_ticker_days (the migration
// filled history up to its deploy day). Once per ET day; a day is ~100k rows
// read by the polled_at index. Errors are logged and the list uses what's there.
let tickerDaysReadyFor = '';
async function topUpTickerDays(today: string): Promise<void> {
  if (tickerDaysReadyFor === today) return;
  try {
    await getDb().transaction().execute(async (trx) => {
      await sql`set local random_page_cost = 1.1`.execute(trx);
      await sql`set local jit = off`.execute(trx);
      const res = await sql`
        insert into screener_ticker_days (ticker, et_date, max_chg)
        select r.ticker, (c.polled_at at time zone 'America/New_York')::date, max(r.change_pct)
        from screener_results r
        join screener_cycles c on c.id = r.cycle_id
        where r.change_pct is not null
          and c.polled_at >= coalesce(
                ((select max(et_date) from screener_ticker_days) + 1)::timestamp at time zone 'America/New_York',
                (${today}::date - 120)::timestamp at time zone 'America/New_York')
          and c.polled_at < (${today}::date)::timestamp at time zone 'America/New_York'
        group by 1, 2
        on conflict (ticker, et_date) do update set max_chg = excluded.max_chg
      `.execute(trx);
      const n = Number(res.numAffectedRows ?? 0);
      if (n > 0) console.log(`[tv-setup] watchlist history topped up: ${n} ticker-days`);
    });
    tickerDaysReadyFor = today;
  } catch (err) {
    console.error('[tv-setup] watchlist history top-up failed:', err instanceof Error ? err.message : err);
  }
}

const intParam = (v: unknown, def: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, Number.parseInt(String(v ?? def), 10) || def));
const numParam = (v: unknown, def: number) => {
  const n = Number(v ?? def);
  return Number.isFinite(n) ? Math.min(1000, Math.max(0, n)) : def;
};

router.get('/watchlist', authMiddleware, async (req, res) => {
  const days = intParam(req.query.days, 90, 1, 180);
  const minChg = numParam(req.query.min_chg, 30);
  const recentDays = intParam(req.query.recent_days, 5, 0, 30);
  const recentMinChg = numParam(req.query.recent_min_chg, 20);
  const today = etToday();
  const cacheKey = `${today}|${days}|${minChg}|${recentDays}|${recentMinChg}`;

  let histTickers: string[];
  const hit = historyCache.get(cacheKey);
  if (hit && Date.now() - hit.at < WATCHLIST_TTL_MS) {
    histTickers = hit.tickers;
  } else {
    await topUpTickerDays(today);
    try {
      histTickers = await getDb().transaction().execute(async (trx) => {
        await sql`set local random_page_cost = 1.1`.execute(trx);
        await sql`set local jit = off`.execute(trx);
        const { rows: r } = await sql<{ ticker: string }>`
          select ticker
          from screener_ticker_days
          where (et_date >= ${today}::date - ${days}::int and max_chg >= ${minChg}::numeric)
             or (et_date >= ${today}::date - ${recentDays}::int and max_chg >= ${recentMinChg}::numeric)
          group by ticker
          order by max(et_date) desc, max(max_chg) desc
          limit ${WATCHLIST_MAX}::int
        `.execute(trx);
        return r.map((x) => x.ticker);
      });
      if (historyCache.size >= 16) historyCache.clear();
      historyCache.set(cacheKey, { at: Date.now(), tickers: histTickers });
    } catch (err) {
      console.error('[tv-setup] watchlist history query failed:', err instanceof Error ? err.message : err);
      return res.status(500).json({ error: 'Watchlist query failed' });
    }
  }

  // Always read today's Momentum tickers fresh (live poller in-memory + today's screener_results).
  let dbTodayTickers: string[] = [];
  try {
    dbTodayTickers = await getDb().transaction().execute(async (trx) => {
      await sql`set local random_page_cost = 1.1`.execute(trx);
      await sql`set local jit = off`.execute(trx);
      const { rows: r } = await sql<{ ticker: string }>`
        select r.ticker
        from screener_results r
        join screener_cycles c on c.id = r.cycle_id
        where c.polled_at >= (${today}::date)::timestamp at time zone 'America/New_York'
        group by r.ticker
        order by max(c.polled_at) desc
      `.execute(trx);
      return r.map((x) => x.ticker);
    });
  } catch (err) {
    console.error('[tv-setup] watchlist today query failed:', err instanceof Error ? err.message : err);
    return res.status(500).json({ error: 'Watchlist query failed' });
  }

  const seen = new Set<string>();
  const todayList: string[] = [];
  const pushToday = (t: string) => {
    const u = t.trim().toUpperCase();
    if (!u || seen.has(u) || todayList.length >= WATCHLIST_MAX) return;
    seen.add(u);
    todayList.push(u);
  };
  for (const t of poller.tvTodayTickers()) pushToday(t);
  for (const t of dbTodayTickers) pushToday(t);

  const runnerList: string[] = [];
  for (const t of histTickers) {
    if (todayList.length + runnerList.length >= WATCHLIST_MAX) break;
    const u = t.trim().toUpperCase();
    if (!u || seen.has(u)) continue;
    seen.add(u);
    runnerList.push(u);
  }

  const nasdaq = await nasdaqTickerSet();
  const fmt = (t: string) => (nasdaq.has(t) ? `NASDAQ:${t}` : t);
  const symbols = [...todayList.map(fmt), ...runnerList.map(fmt)];
  res.json({
    data: {
      symbols,
      today: todayList.length,
      runners: runnerList.length,
      days,
      min_chg: minChg,
      recent_days: recentDays,
      recent_min_chg: recentMinChg,
      generated_at: new Date().toISOString(),
    },
  });
});

export default router;
