// Telegram Bot API client — pushes screener alerts to a chat so they reach the
// user 24/5, independent of whether a browser dashboard is open. No-ops cleanly
// when TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID are unset. Also exposes the
// long-poll getUpdates helper the TelegramBotService uses to receive commands.

const TIMEOUT_MS = 6000;

export function telegramEnabled(): boolean {
  return !!(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
}

// ── Per-component alert kill switches ─────────────────────────────────────
// ALERTS_DISABLED env var: comma-separated component slugs whose Telegram
// pushes are suppressed. Detection, tier_events grading, and the dashboard
// are NEVER affected — this mutes the phone, nothing else (the architecture:
// compute always → grade always → alert selectively → display selectively).
// Dedup sets still mark suppressed alerts, so re-enabling mid-day does not
// replay the day's backlog. Parsed lazily (env loads after module import).
export type AlertComponent =
  | 'momentum'      // fresh-news momentum rows (strong/major catalyst)
  | 'ignition'      // runner_score ≥ alert line / premium catalyst
  | 'new_ignition'  // 🆕 recently-appeared ignition building up
  | 'fresh_burst'   // 🚀 first-sight nano-float burst
  | 'accum'         // 🤫 sustained accumulation + bullish news
  | 'tick_watch'    // 👀 price-led watch flag
  | 'tick_catch'    // 🛰️ volume-confirmed catch
  | 'radar'         // 📰 news radar (strong/major urgency)
  | 'dual_signal'   // momentum+ignition dual-signal
  | 'swing'         // swing-score breakout
  | 'ema_cross'     // 📈 volume-confirmed EMA cross (any timeframe)
  | 'ema_reclaim'   // ↗ volume-confirmed price-reclaim of EMA 10+65 (parallel channel)
  | 'edge_armed'    // Edge ticker reached a configured EMA/VWAP decision zone
  | 'edge_entry'    // Edge closed-bar bounce/reclaim + MACD confirmation
  | 'edge_bailout'  // Edge closed below its configured bailout level
  | 'vwap_reclaim'  // ↑ session-VWAP reclaim CONFIRMED on a closed 1m candle (Live Ticks list)
  | 'grade_aplus'   // 🅰️ first A+ of the day for a Momentum ticker (opportunity-alerts.ts)
  | 'fast_move'     // ⚡ Momentum ticker +10% within ~60s on volume
  | 'news'          // 📰 fresh headline on a Momentum ticker (phone: catalyst ≥40)
  | 'tv_setup'      // 📐 TradingView VWAP setup, every stage (tv-setups.ts)
  | 'tv_pullback'   // 📐 PULLBACK setup (script v10): price back near VWAP after a run
  | 'tv_broken'     // 📐 … a pullback closed under its line (always a silent message)
  | 'tv_held'       // 📐 … a pullback ran +10% (always a silent message)
  | 'tv_cross'      // 📐 VWAP + BB cross (script v21): a candle crossed over the session VWAP and the BB upper band
  | 'tv_retest'     // 📐 VB retest (script v28): back at the VWAP line after the VB candle, and bounced
  | 'tv_ema'        // 📐 EMA cross (script v35): the EMA of a timeframe's closes crossed above a VWAP line
  | 'tv_bounce'     // 📐 EMA bounce (script v37): after an EMA cross, a pullback to the EMA or the VWAP, then a green close above the EMA
  | 'tv_band'       // 📐 BAND (script v40; its own stage since 2026-11-16): the BB upper band crossed above a VWAP line
  | 'tv_turn'       // 📐 TURN (script v47): after its basis fell and turned up, price closed above it, came back to it and bounced
  | 'tv_pop'        // 📐 POP (script v48): a run's high got well above its basis — a heads-up, no entry
  | 'tv_back'       // 📐 BACK (script v48): the first pullback to the basis after a POP, at its bounce — the entry
  | 'tv_tap'        // 📐 TAP (script v57): a touch of a VWAP line from below, then the turn up off the Bollinger middle
  | 'tv_brk'        // 📐 BREAKOUT (script v59): through the Bollinger upper band, back to its basis, then over the push's high
  | 'tv_line'       // 📐 LINE (script v60): the BREAKOUT's heads-up, the pullback is in and the push's high is the line to break
  | 'tv_jump'       // 📐 JUMP (script v64): a low at the Bollinger lower band, then the first close back over its basis
  | 'tv_pull'       // 📐 PULL (script v65): Option A front-side pullback approaching a rising 20 EMA above VWAP
  | 'tv_t2'         // 📐 2T (script v68): 15m 2-consecutive EMA 7 touch → 3rd candle Projected EMA heads-up (Momentum only)
  | 'tv_t2h'        // 📐 2T by hand (script v72): a 2T too steep, too far below the high or under the VWAP for the automation
  | 'tv_sqz'        // 📐 SQZ (bb-ema-distance v2.3): Fresh Squeeze Expansion (BB↑ − EMA crossed above Signal out of a tight coil)
  | 'tv_year';      // 📐 any setup message about the year VWAP alone (PULLBACK v14, VB v22)
// (tv_rsi / tv_dip / tv_macd / tv_basis went with their stages on 2026-11-22, script v44.)
let disabledAlerts: Set<string> | null = null;
export function alertDisabled(component: AlertComponent): boolean {
  if (!disabledAlerts) {
    disabledAlerts = new Set(
      (process.env.ALERTS_DISABLED ?? '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );
    if (disabledAlerts.size > 0) {
      console.log(`[telegram] ALERTS_DISABLED — muted components: ${[...disabledAlerts].join(', ')}`);
    }
  }
  return disabledAlerts.has(component);
}

// Escape text for Telegram's HTML parse mode — only & < > are special, and the
// same escaping makes a URL safe to drop into an <a href="…"> attribute.
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface SendOptions {
  // Quiet send — for command replies. Alerts default to a noisy push so the
  // chat actually pings on the user's phone.
  disableNotification?: boolean;
}

// Send an HTML-formatted message. Returns false (never throws) on any failure
// so a flaky Telegram call can't disrupt a poll cycle.
export async function sendTelegram(html: string, opts?: SendOptions): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return false;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: html,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        disable_notification: opts?.disableNotification ?? false,
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      console.error(`[telegram] sendMessage failed: HTTP ${res.status}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error('[telegram] send error:', err);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// ── getUpdates — long-polling, for the command bot ────────────────────────
// Telegram supports HTTP long-polling: the server holds the request open until
// new updates arrive or `timeout` elapses. One outstanding request at idle, a
// few per minute when busy — well under the rate limit.

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: string };
    from?: { id: number; username?: string };
    text?: string;
    date: number;
  };
}

const LONG_POLL_TIMEOUT_S = 25;

export async function getUpdates(
  offset: number,
  timeoutSec = LONG_POLL_TIMEOUT_S,
): Promise<TelegramUpdate[]> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return [];

  const ctrl = new AbortController();
  // Allow a few seconds of slack over the long-poll timeout so the server has
  // a chance to respond before fetch aborts.
  const timer = setTimeout(() => ctrl.abort(), (timeoutSec + 5) * 1000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        offset,
        timeout: timeoutSec,
        allowed_updates: ['message'],
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      console.error(`[telegram] getUpdates failed: HTTP ${res.status}`);
      return [];
    }
    const json = (await res.json()) as { ok: boolean; result?: TelegramUpdate[] };
    return json.ok && Array.isArray(json.result) ? json.result : [];
  } catch (err) {
    // Abort = long-poll naturally expired; not an error.
    if ((err as { name?: string })?.name !== 'AbortError') {
      console.error('[telegram] getUpdates error:', err);
    }
    return [];
  } finally {
    clearTimeout(timer);
  }
}

// One-time call at bot startup to populate the / menu in the Telegram client.
// Never throws — a failure here is cosmetic.
export async function setBotCommands(
  commands: { command: string; description: string }[],
): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  try {
    await fetch(`https://api.telegram.org/bot${token}/setMyCommands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ commands }),
    });
  } catch (err) {
    console.error('[telegram] setMyCommands failed:', err);
  }
}
