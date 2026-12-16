# tws-bridge

A small program that runs on this Mac, next to TWS. It lets the dashboard in the browser do four things in the TWS you are already logged in to:

1. **Focus**: make the TWS windows linked to one display group jump to an alert's ticker.
2. **Order**: place your usual bracket (limit buy + take-profit + stop-limit) with one click; as a **stop entry** (`entry: "stop"`), the same bracket with a buy that waits above the alert's price (see "Stop entry"); or as a **resting limit entry** (`entry: "limit"`), a GTD limit buy resting at a specific alert level such as the 20 EMA (see "Resting limit entry").
3. **Chase**: move a buy that has not filled up to the ask, with one click (see "Chase").
4. **Sell**: get out of what an order bought, at the bid, with one click (see "Sell").

And, since 2026-11-28, a fifth that needs no click once you have switched it on: the **automation** buys every yellow POP alert of one hour of the day by itself and sells by itself (see "Automation"). It is off until you switch it on in the dashboard, and it trades a paper account only.

The browser page talks to the bridge at `http://127.0.0.1:8765`; the bridge talks to TWS over TWS's own socket API. Nothing about orders goes to the pnldash server.

What it does not do:

- With the automation off, it never places or changes an order by itself. Every order, chase and sell is one click of yours; nothing is retried, queued or re-sent, also not after TWS reconnects. There is no loop or timer that follows a price. The one thing it sends on its own is a cancel, in three cases (see "What the bridge does on its own"). With the automation on, what it sends by itself is what "Automation" lists, and nothing else; a clicked order is still never touched without a click.
- It does not take prices from the web page. The page sends the ticker, the alert's price, the alert's stop and a quantity (a chase and a sell send only the order's id); the limit, take-profit and stop are worked out here from `config.json` and TWS's own quotes.
- It does not listen on the network: `127.0.0.1` only, and every call needs the token from `config.json`.
- It does not watch the position of an order you clicked. After the buy fills, the take-profit and the stop live in TWS; the bridge touches them again only when you click Sell, or to cancel one that is left working after the order has sold everything. (The positions the automation bought are watched: see "Automation".)
- It never sells more than an order bought, and never more than the account holds: it cannot open a short.
- It trades US stocks only (`STK` / `SMART` / `USD`), long only.

## One-time TWS settings

In TWS: **File → Global Configuration → API → Settings**

- tick **Enable ActiveX and Socket Clients**
- untick **Read-Only API** (needed for orders, step 2; focus works with it ticked)
- **Socket port**: `7497` on the paper login (TWS's default for paper; live is `7496`)
- tick **Allow connections from localhost only**

Then link the windows that should follow the alerts (chart, order entry, Level 2 …): click the chain-link icon in each window's title bar and pick the same colour group for all of them. TWS shows a colour; the API knows the groups only by number, and the bridge moves the one whose number is `displayGroup` in `config.json` (default `1`).

To find the number, look at what the bridge prints a second or so after it connects: what each group shows, read from TWS.

```
display groups: 1 nothing · 2 nothing · 4 WHLR ← windows are linked here · 5 nothing
displayGroup is 1 but the linked windows look like group 4: set "displayGroup": 4 in config.json and restart
```

The group that shows the ticker your windows show is yours. The second line appears only when `displayGroup` looks wrong, and it is a guess (a group no window is linked to shows nothing, so a single group that shows something is taken to be the linked one). It is said once per connection; `GET /status` carries the same, kept current, as `display_groups`. Reading the groups changes no window and sends nothing but the group subscriptions and ticker lookups.

After that the console says each time the configured group changes, and whether a focus did it (`group 4 now shows RAYA (755531415@SMART) ← focus`) or it was changed in TWS (`← changed in TWS`). If a focus is marked there and no window moved, the windows are linked to another group. The log keeps the same trail for every group (see "The log").

## Start

```bash
cd tools/tws-bridge
npm install --ignore-scripts     # once
npm start
```

The first start creates `config.json` with a random `token` and prints where the file is (never the token). Put that token into the dashboard's bridge setting. Stop the bridge with Ctrl+C: orders that are already in TWS stay in TWS.

TWS can be started before or after the bridge; the bridge keeps trying to connect and says so once.

Quick check from a terminal:

```bash
TOKEN=$(node -p "require('./config.json').token")
curl -s -H "X-Bridge-Token: $TOKEN" http://127.0.0.1:8765/status
curl -s -H "X-Bridge-Token: $TOKEN" -H "Content-Type: application/json" \
     -d '{"ticker":"AAPL"}' http://127.0.0.1:8765/focus
curl -s -H "X-Bridge-Token: $TOKEN" -H "Content-Type: application/json" \
     -d '{"ticker":"AAPL","alert_price":190}' http://127.0.0.1:8765/preview
```

`/preview` shows the order `/order` would send and sends nothing.

## config.json

Read once, at the start: after an edit, restart the bridge. A missing or unknown setting, a negative number or a port clash stops the start with the list of what is wrong. The exception is the settings marked *optional* below: they were added after the first `config.json` files were written, so a file without them still loads and each takes its default. Add them to your file when you want another value. The bridge writes the file itself only to save the halt switch.

| Setting | Default | Meaning |
|---|---|---|
| `tws.host`, `tws.port`, `tws.clientId` | `127.0.0.1`, `7497`, `77` | Where TWS's API listens. `7497` = TWS paper, `7496` = TWS live. The client id must not be used by another API program (and not `0`). |
| `http.port` | `8765` | The bridge's own port, always on `127.0.0.1`. |
| `token` | random | The secret the dashboard sends as `X-Bridge-Token`. 64 hex characters. |
| `allowedOrigins` | `https://pnldash.uz`, `http://localhost:5173` | The pages allowed to call the bridge from a browser. |
| `displayGroup` | `1` | The number of the TWS display group that `/focus` moves (the bridge prints what each group shows when it connects). |
| `paperOnly` | `true` | Orders only when every account TWS reports is a paper account (id starts with `D`). |
| `enabled` | `true` | `false` = no orders at all (focus still works). |
| `halted` | `false` | The off switch; the dashboard can flip it (`POST /halt`). |
| `order.qty` | `100` | Shares, when the click does not say and `order.amountUsd` is `0`. |
| `order.amountUsd` | `0` | *Optional.* Dollars per buy. Above `0`, a click that names no quantity buys as many whole shares as this pays for at the buy's limit (rounded down, so the order never costs more), and `order.qty` is not used. `0` = off. May not be above `limits.maxNotionalUsd`. |
| `order.priceFrom` | `"alert"` | `"alert"`: the limit starts from the alert's price. `"ask"`: from TWS's ask at the click (needs real-time data in TWS; waits at most 0.8 s). |
| `order.askFallback` | `"alert"` | *Optional.* With `priceFrom: "ask"`, what a buy does when TWS gives no live ask at the click: `"alert"` prices it from the alert instead and says so; `"none"` refuses (`no_ask`). A chase and a sell never fall back. |
| `order.limitOffsetPct` | `1.0` | Buy limit = that price + this %. |
| `order.quickLimitOffsetPct` | `limitOffsetPct` | A quick order's buy limit = the live ask + this %, for the buy and for its chase (0 to 20; a file without the key uses `limitOffsetPct`). The exits are measured from that limit, so a larger offset puts the stop that much nearer to where the buy fills. |
| `order.maxChasePct` | `3.0` | If the limit would be more than this % above the alert's price: no order ("price has run N% past the alert"). A chase has the same cap. |
| `order.takeProfitPct` | `10.0` | Take-profit = limit + this %. `0` = no take-profit. |
| `order.stopPct` | `5.0` | Stop = limit − this %. `0` = no stop at all. |
| `order.stopLimitOffsetPct` | `1.0` | The stop's own limit = stop − this %. |
| `order.useAlertStop` | `true` | Use the alert's stop instead, when it is below the limit and no more than 3 × `stopPct` under it. |
| `order.outsideRth` | `true` | Orders may work in the pre-market and after hours. |
| `order.maxChases` | `5` | *Optional.* Most chases of one buy, and most later moves of one sell. A whole number, 0 to 20; `0` switches `/chase` off. |
| `order.sellOffsetPct` | `2.0` | *Optional.* A sell's limit = TWS's bid − this %. 0.1 to 20. |
| `order.entryStopPct` | `3.0` | *Optional.* A stop entry's trigger = the alert's price + this %. 0 to 50; `0` = no stop entries (`entry: "stop"` is refused, `stop_entry_off`). |
| `order.entryStopLimitPct` | `1.0` | *Optional.* A stop entry's limit = its trigger + this %: the most it pays once triggered. 0.1 to 20. |
| `order.entryValidSec` | `300` | *Optional.* How long a stop entry waits, in whole seconds, before IB cancels it. 10 to 3600. |
| `order.entryLimitOffsetPct` | `0.5` | *Optional.* A resting limit entry's buy limit = `limit_price` + this % (nearest tick; 0 to 10). Lets the buy fill slightly above a fast-moving EMA/level. |
| `order.entryLimitValidSec` | `600` | *Optional.* How long a resting limit entry waits, in whole seconds, before IB cancels it (`GTD`). 10 to 3600. |
| `order.entryLimitMaxBelowPct` | `3.0` | *Optional.* Anti-knife guard for `entry: "limit"`: if TWS's live ask is already more than this % *below* `limit_price` when clicked, the order is refused (`422 below_level`). `0` = off; skipped cleanly if no live quote arrives. |
| `order.watchStop` | `false` | *Optional.* Stop guard for clicked orders (see below): when `true`, the exit watch monitors clicked orders holding shares with a working stop and ONLY if IBKR's stop fails to fill after price hits or drops under it (still `<= stop` after 1.5 s grace), cancels the stuck stop and sells at the bid until flat. Never touches take-profit, never moves/trails stops, never runs `runOverBand` or `earlyCut`. |
| `limits.maxShares` | `500` | Most shares in one order. |
| `limits.maxNotionalUsd` | `1000` | Most dollars in one order (shares × limit). |
| `limits.maxOrdersPerDay` | `20` | Orders per New York date. Counted from the log, so a restart does not reset it. |
| `limits.duplicateWindowSec` | `10` | The same ticker again within this many seconds is refused as a duplicate. A click after an order TWS has reported cancelled with nothing filled is not one (since 2026-12-11): it is the next try. |
| `auto` | | *Optional*, the whole section and every key in it: the automation's settings (see "Automation"). A file without it runs on the defaults below. Whether the automation is on is not here: that is the dashboard's switch, kept in `state.json`. |
| `auto.windows` | one: `04:00`–`05:00`, `400`, `2000` | The ranges of the day it buys in, 1 to 8 of them: a list of `{ "start", "end", "amountUsd", "budgetUsd" }`, all four in each. `start` / `end`: New York time, `"HH:MM"`, alerts from the first up to (not including) the second; no buy waits past `end`. `amountUsd`: dollars a buy. `budgetUsd`: the dollars of buys that may fill in the range in a day (`budgetUsd ÷ amountUsd` trades). Ranges may touch, not overlap. |
| `auto.maxWaiting` | `5` | The most buys waiting at once (placed, nothing filled yet), whatever has filled. 1 to 50. |
| `auto.maxOrdersPerDay` | `60` | The most buys placed in one New York day, filled or not, over all ranges. 1 to 500. |
| `auto.cashUsd` | `0` | The day's money, as a cash account counts it (see "The day's money" below): what the automation may spend in one New York day, POPs and BKs together, by the buys that filled; 0 = no such limit. 0, or at least the largest range's `amountUsd`. |
| `auto.checkCash` | `false` | Before each buy (with the automation On), read the account's settled cash from TWS and skip a buy it does not cover, or every buy while TWS does not say. The real account's guard. |

(`auto.windowStart`, `auto.windowEnd`, `auto.amountUsd`, `auto.budgetUsd` and `auto.maxTrades` existed for a few hours on 2026-11-28 and are gone: they are a range's settings now. A file that still has one is refused at the start, and says which.)

| Setting | Default | Meaning |
|---|---|---|
| `auto.entryStopPct`, `auto.entryStopLimitPct`, `auto.entryValidSec` | `5.0`, `1.0`, `300` | The waiting buy: its trigger above the alert's price, its limit above the trigger, and how long it waits. |
| `auto.entryUnfilledSec` | `0` | A buy of the automation that has **triggered** (TWS reports it `Submitted`) and has filled nothing this many seconds later is cancelled ("A buy that triggers and does not fill", below). `0` = off; otherwise 2 to 600. |
| `auto.entryFrom`, `auto.entryOverHighPct` | `"close"`, `1` | Where the waiting buy's trigger is measured from: `"close"` = `entryStopPct` over the alert's price (the POP candle's close); `"high"` = `entryOverHighPct` over the POP candle's high (script v56's `high`, the feed's `pop_high`; an alert without it is skipped, `no_high`). The limit, the wait and the exits are as for `"close"`; the exits are measured from the trigger either way. 2026-12-03, at the operator's "buying above the POP candle high seems like a good opportunity to catch the stock who has an intention to move higher" and "let's build it" (`apps/api/scripts/research/ema-vwap/pop_break_study.py`: on 3-minute candles, 1% over the high waiting 15 minutes was ahead of 7% over the close on every day measured). |
| `auto.maxTriggerGapPct` | `0` | With `entryFrom: "high"`: skip a POP whose buy trigger sits more than this many percent above the alert's price (a huge upper wick on the POP candle; reason `wide_trigger_gap`). `0` = no such rule. 0 to 100. |
| `auto.takeProfitPct`, `auto.stopPct`, `auto.stopLimitOffsetPct` | `20.0`, `10.0`, `3.0` | Its exits, measured from the trigger; the stop's own limit under the stop. Both exits are always sent. |
| `auto.takeProfitPortion` | `0.5` | The part of the shares the take-profit order is for (rounded down, at least one share). `1` = all of them. 0.1 to 1. |
| `auto.stopToEntryAtPct` | `10.0` | Once the bid has been this many percent above what the shares cost, the stop is moved up to that cost. `0` = not before the take-profit has sold (after it, the stop of the rest is at the cost in any case). |
| `auto.trailPct` | `20.0` | After the take-profit has sold its part, the stop of the rest follows the highest bid this many percent under it. `0` = no trailing; otherwise 5 to 90. |
| `auto.trailSteps` | `[]` | A stepped trail in place of `auto.trailPct`: a list of up to 5 steps `{ "fromPct", "trailPct" }`, their `fromPct` rising. Once the take-profit's part has sold, the stop of the rest trails the highest bid by the `trailPct` of the highest step whose `fromPct` the trade's best gain (the highest bid over the cost) has reached, and never moves down, so a wider step only waits for the price to lift it. The operator's (2026-12-02, research 4x: the one schedule ahead of the flat 20% on every set): `[{ "fromPct": 10, "trailPct": 15 }, { "fromPct": 30, "trailPct": 20 }]`. Empty: `auto.trailPct` alone. |
| `auto.runOverBand` | `false` | The take-profit left open while the price runs over the Bollinger band ("Kept past the take-profit", below): on, a POP's trade whose take-profit price stands over the band's upper line (20, 2, an EMA basis, 3-minute candles) is not sold there; its stop goes up and it is sold when a 3-minute candle closes under the band. Needs `auto.takeProfitPortion` 1. |
| `auto.runStopPct` | `10.0` | With `runOverBand`: a kept trade's stop, this many percent over the price the exits were measured from (the buy's trigger). Under `auto.takeProfitPct`. It is also how far up the bid must be before the take-profit is moved out of the way at all. |
| `auto.runCeilingPct` | `100.0` | With `runOverBand`: where the take-profit order waits while a trade is left open, percent over that same price. Over `auto.takeProfitPct`. A trade that gets there is sold there. |
| `auto.runBandMinutes` | `3` | With `runOverBand`: the length of the band's candles in minutes, `2`, `3` or `5`. The band is read after each such candle's end, and a kept trade is sold at the first such candle that closes under the band's upper line ("The band's candles", below). |
| `auto.earlyCut` | `"off"` | The "never worked" cut (below): `"sell"` sells a POP's trade at the bid when a 3-minute candle closes more than `earlyCutUnderPct` under what its shares cost and the trade has never been `earlyCutUpPct` over it; `"watch"` sells nothing and writes down what it would have sold (`auto_cut`); `"off"` reads nothing for it. |
| `auto.earlyCutUnderPct` | `3.0` | The cut's close: this many percent under what the shares cost. Under `auto.stopPct`. |
| `auto.earlyCutUpPct` | `3.0` | A trade that has been this many percent over its cost has worked, and the cut is over for it. Under `auto.takeProfitPct`. |
| `auto.maxAlertAgeSec` | `60` | An alert older than this when it reaches the bridge is not bought. |
| `auto.minPrice` | `0.5` | An alert whose price is under this many dollars is not bought ("skipped: its price … is under the floor"). `0` = no floor. |
| `auto.minRanPct` | `0` | A POP is bought only when its run's high is at least this many percent above its basis (the alert's `ran`; the script's own floor is 10). `0` = every POP. While it is set, an alert that does not carry `ran` is not bought. The operator's: `12`. |
| `auto.minRvol1` | `0` | A POP on a stock of the dashboard's Momentum list is bought only when the list's RVol 1m of that stock is at least this many percent at the alert. `0` = no such rule. A stock that is not on the list has no such reading, and the rule does not apply to it. The operator's: `12000`. |
| `auto.maxBandWidthPct` | `0` | The Bollinger filter. A POP is bought only when the band (20, 2, on the 1m candles) stood no wider than this three candles before the POP candle: upper line to lower, in percent of its middle (the alert's `bbw`, sent by script v51 and later). `0` = no such rule. While it is set, an alert that carries no reading is not bought. The operator's: `9.6`. |
| `auto.needCloseOverBand` | `false` | A POP is bought only when its candle closed over the band's upper line (the alert's `bbo` above 0, script v51). While it is set, an alert that carries no reading is not bought. |
| `auto.maxSpreadPct` | `0` | The spread rule: a POP whose stock's bid and ask stand further apart than this, in percent of their middle, is skipped (`wide_spread`). The quote is asked of TWS when the alert comes; with no quote the POP goes through. 0 = no such rule. 0 to 100. |
| `auto.logQuotes` | `false` | For the log alone: after each yellow POP is decided (bought, would be bought or skipped), the stock's live bid and ask are read from TWS once and written as an `auto_quote` line with the spread. A read: no decision and no order waits for it, nothing is decided by it. It needs TWS connected and real-time data for the stock; without them the line has no prices, or there is no line. |
| `auto.saveCandles` | `false` | For the data alone: the one-minute candles (trades, every session) of every stock that had a yellow POP, a BK decision or (since 2026-12-02, for the 3-minute alert, where most POPs are gray) a gray POP, for its day and the trading day before it, are read from TWS three hours after its last POP and kept in `logs/candles/<New York date>/<TICKER>.json`. The day before is there so that a band or an average of the chart can be worked out for the day's first minutes too. A read and a file: no order, no market-data line, nothing waits for it. It needs TWS connected when a stock's three hours are up (or later: what was missed is fetched after the next start, for today and yesterday). |
| `auto.saveFineCandles` | `false` | For the data alone: TWS's 5-second candles (trades, every session) of the hour around every yellow POP the automation bought or would have bought, from five minutes before its alert to 55 after, read once that hour is over into `logs/candles-5s/<New York date>/<TICKER>-<the alert's New York time, hhmmss>.json` (one request a POP: an hour is the most TWS gives of 5-second candles at once; two requests a minute at most; a failed one is tried three times). Kept to learn what a tighter first stop would have done in the seconds after a buy, which one-minute candles do not show (`apps/api/scripts/research/ema-vwap/pop_early_exit_study.py`). A read: no order, no market-data line. |
| `auto.popCandleMinutes` | `0` | The one candle whose alerts the automation trades, in minutes (`3` for the 3-minute alert). A POP or BACK alert of another candle (its `candle_tf`; one minute when the alert names none) is never decided on, in any mode: a POP is written down as an `auto_recorded` line and, a yellow one, has its stock's one-minute candles (`saveCandles`) and the 5-second candles of its hour (`saveFineCandles`) kept; a BACK is passed over. It places nothing and uses up no trade, range, money or count. `0` = alerts of every candle are traded, as before. See "A second alert for the data". |
| `auto.deltaEntryWatch` | `false` | The delta entry watch: every yellow POP of the 1-minute alert (whether the plan reads that alert itself, `popCandleMinutes` 1 or 0, or passes it over) is judged by its candle's delta from TWS's 1-second candles, and what the operator's rule would buy is written down as `auto_delta_entry` lines; the seconds read are kept in `logs/delta-entry/`. It places, changes and cancels nothing in any mode. See "The delta entry watch". |
| `auto.deltaEntryCutPct` | `20` | The net of a candle, in percent of its volume, from which it counts as bought. |
| `auto.deltaEntryWaitMin` | `15` | How many minutes a stock is followed after a POP whose own candle was under the cut. |
| `auto.deltaWatch` | `false` | The delta watch (below): for every order that holds shares, the volume delta of each 3-minute candle since the buy from TWS's 5-second candles, written down, with a line when a divergence the research sold on appears. It reads and writes; it places, changes and cancels nothing. |
| `auto.backWatch` | `false` | The BK channel: with it on, every BACK alert that follows a yellow POP is judged by the BK's own rule beside the POPs and written down as an `auto_back` line (what it bought, would buy, or why not), and shown in the panel's list with "BK:" in front. It has no hand on a POP's buy, budget or one trade a ticker. It buys only with `auto.backBuy` as well. See "The BK channel" below. |
| `auto.backMaxCandles` | `10` | A BK counts only within this many candles of its POP (the alert's `since`). |
| `auto.backMaxBandWidthPct` | `9.6` | A BK counts only when its POP came out of a band no wider than this, in percent (the alert's `bbw`; a BACK's message carries its POP's reading). `0` = no such rule. Its own number: `auto.maxBandWidthPct` is the POPs'. |
| `auto.backLimitPct` | `0.5` | Where the BK's buy limit sits: this many percent over the line its BACK touched (the alert's `touched`), or over the live ask when the ask is under the line. Watching, the alert's price stands for the ask. |
| `auto.backTakeProfitPct` | `7` | The BK's take-profit, for all its shares: this many percent over the line (or over the ask under it). |
| `auto.backStopPct` | `5` | The BK's stop: this many percent under the line (or under the ask under it). Its own limit is `auto.stopLimitOffsetPct` under it, as for a POP. |
| `auto.backBuy` | `false` | With the automation On, the BK channel buys: a BK that passes is bought at once, a limit `auto.backLimitPct` over the line (over the ask when the ask is under the line; from the alert's price when TWS gives no ask in time), for the range's dollars, with its own exits and the POP's exit watch. Off, or in Watch only, it only writes down what it would buy. |
| `auto.backValidSec` | `60` | How long a BK's buy waits to fill; IB cancels it then (a good-till-date limit), never past its range's end. One that ends unfilled gives back its place and its ticker. |
| `auto.backMaxChasePct` | `6` | A BK's limit at most this many percent above the BACK alert's price (`chase`). With the limit at the line it bites only on an alert priced far under the line it touched (the price fell through it in one tick). |
| `auto.backNeedGreenPop` | `false` | A BK counts only when its POP's candle closed green: the alert's `body` (script v54; a BACK carries its POP's) above 0. An alert without it is skipped while this is on (`not_green`). |
| `auto.backAnyPop` | `false` | A BK after a gray POP counts too: the helper remembers every POP, gray ones included (their `auto_alert` line carries the price), and judges a BACK whether or not its POP was gray. For the 3-minute alert, where nearly every POP after a stock's first fails the volume test. |
| `auto.backNeedClose` | `false` | Only a BACK sent at its touch candle's close above the basis is a BK (script v55's "The touch's close above the basis", the alert's `at close`); one sent at the touch or at the bounce's close is skipped (`not_at_close`). Such a BK is bought from its own price, that close, whatever this says, and its "under its POP" test reads the level it touched. |
| `auto.backExit` | `"back"` | A BK's exits: `"back"` = its own (`backTakeProfitPct` for all the shares, `backStopPct`); `"pop"` = the POP's numbers (`takeProfitPct` for `takeProfitPortion` of the shares, `stopPct`), from the price the buy was worked out from, and the exit watch moves the stop to the entry at `stopToEntryAtPct` and trails the rest as `trailPct` / `trailSteps` say, as for a POP's. |
| `auto.backTrailSteps` | `[]` | The BK channel's own stepped trail, each `{ "fromPct", "trailPct" }` as `trailSteps`, in place of it for the BKs' trades; empty = the BKs trail as the POPs do. 2026-12-03: the operator moved the POPs' trail to 15% from +10% and 10% from +50%, which cost the 3m BK more than it gave the POPs (`apps/api/scripts/research/ema-vwap/pop_break_exit_study.py`), so the BKs keep 15% from +10% and 20% from +30% here. |
| `auto.backPerTicker` | `1` | BKs of one stock a day, 1 to 10. Over 1, the next BK of a stock is bought only once its last one is over (nothing waiting, nothing held: `ticker_busy`); a BK that ended unfilled does not count. In Watch only the BKs it would have bought count against the number alone. |
| `auto.paperOnly` | `true` | The automation's own lock: no order on an account that is not a paper one, whatever `paperOnly` says. By hand only. |
| `auto.tpGraceMs`, `auto.stopGraceMs`, `auto.resellMs` | `1500`, `1000`, `2000` | The exit watch: how long after the take-profit's price traded, or the stop came due, it sells at the bid; and how often an unfinished sell is moved down. |

Besides `config.json` the bridge keeps `state.json` in the same folder: the automation's switch and where its alerts come from (the server's address and a token for its alert stream). The bridge writes it; you never need to edit it. Deleting it switches the automation off and forgets the stream (the dashboard sets it up again). Like `config.json` it is owner-only and git-ignored.

Prices are rounded to the US tick: $0.01 from $1 up, $0.0001 below $1. The buy limit and the take-profit go to the nearest tick, the stop, its limit and a sell's limit down. A stop entry's trigger goes to the nearest tick and its limit up, so the limit is never under the trigger.

The buy is a `DAY` limit order; the take-profit and the stop are `GTC` and stay until one fills or you cancel them. A sell order the bridge places itself is a `DAY` limit order. A stop entry's buy is a stop-limit good till its time (`GTD`); its exits are `GTC` as always.

### Sizing a buy in dollars

With `order.amountUsd` above `0`, the quantity of a buy is `amountUsd ÷ limit`, rounded down to whole shares, where the limit is the rounded price the order carries: `$400` at a limit of `2.53` is 158 shares (`$399.74`). A click that names a quantity (`qty`) uses that quantity instead. All the limits still apply to the result, and say so in dollars: "$400 at 0.0412 is 9,708 shares, above maxShares (500)". If one share costs more than the amount, the order is refused (`too_expensive`). `/preview`, `/order` and each item of `/orders` carry `sizing`: `{ "mode": "usd", "amount_usd": 400 }` or `{ "mode": "shares" }`.

A chase never changes the quantity. The buy then costs more than the amount, by what the chase added to the price and no more (at most `maxChasePct` above the alert).

## Stop entry

A buy that waits above the alert's price: if the price keeps going up it is caught, if not nothing is bought. `/order` (and `/preview`) with `"entry": "stop"`; `"entry": "now"`, or no `entry` at all, is the buy as before.

- The buy is a `BUY STP LMT`: it triggers when the price trades at the **trigger** = the alert's price + `entryStopPct` (nearest tick), and then buys at no more than its **limit** = the trigger + `entryStopLimitPct` (rounded up to the tick). With the defaults, an alert at 0.3566 waits for 0.3673 and pays at most 0.3710; an alert at 2.50 waits for 2.58 and pays at most 2.61.
- It is priced from the alert alone: no ask is read, whatever `priceFrom` says, and `price_from` is `"alert"`. `maxChasePct` does not apply to it: its distance from the alert is `entryStopPct` + `entryStopLimitPct` (the `limit` check of `/preview` says so).
- It waits at most `entryValidSec`: it goes to TWS with time in force `GTD` and `goodTillDate` = the time of the click + `entryValidSec`, on a whole second, in IB's UTC form `YYYYMMDD-HH:MM:SS` (`20261125-15:05:00`). IB cancels it then by itself, and its exits with it: nothing in the bridge times it or cancels it. `outsideRth` is as configured.
- The exits are the usual ones, measured from the trigger (the fill is expected at it or just above): take-profit = trigger + `takeProfitPct`, stop = trigger − `stopPct` (or the alert's stop, when it is below the trigger and no more than 3 × `stopPct` under it), the stop's own limit under it. They stay `GTC`. A take-profit that would not be above the buy's limit is refused (`bad_prices`).
- Sized in dollars (`amountUsd`), the shares are worked out at the buy's limit, the most a share can cost; `maxNotionalUsd` is checked at the limit too.
- Every rail of `/order` holds: enabled, the halt, `paperOnly`, TWS connected and online, the daily count, the ticker's duplicate window, one order per alert, a stale alert, `maxShares`, `maxNotionalUsd`. A stop entry that waits is a working order: it holds its alert and counts for the day. When IB expires it, or you cancel it, with nothing filled, the alert is free again (the usual rule).
- While it waits TWS usually reports it `PreSubmitted`: it is working, nothing has filled, and nothing the bridge does on its own touches it.
- `/chase` refuses it, `409 not_chaseable` ("this buy waits for 0.3673: cancel it and buy now instead"). `/cancel` works as for any buy. Once it fills it is an order like any other: `/sell`, the exits and the clean-up of a sell order left working are unchanged.
- When IB cancels it at its time with nothing filled, `/orders` shows it `Cancelled` with `note` "expired unfilled at 10:05:00 New York" (the time is its `good_until`). That is worked out, not said by TWS: `Cancelled`, nothing filled, at or after `good_until` (2 s of slack for the two clocks), and no cancel asked for by the bridge (`/cancel`, a `/sell` that had to, or a clean-up). A notice from TWS about it afterwards does not replace that note.
- What the bridge cannot see: an expiry that happens while the bridge is not running. TWS's list of open orders at a connection holds only working orders, so after such a restart the order may go on reading as working (and holding its alert) until TWS says something about it. Look at it in TWS.

## Resting limit entry (2026-12-16)

For Option A `PULL` alerts (and any setup card that carries a target level): a resting `BUY LMT` placed at a level *below* the
current price so you buy the pullback cleanly without chasing green candles. Triggered by a human click only (`POST /order` or
`POST /preview` with `"entry": "limit"` and a positive `"limit_price"`, e.g. the alert's 20 EMA); never used by automation and
not available on `quick: true` orders.

- **Limit & exits:** Buy limit = `limit_price × (1 + entryLimitOffsetPct / 100)` (default `+0.5%`, nearest US tick). Take-profit
  and stop are measured from that buy limit (`takeProfitPct` / `stopPct`, `GTC`, `useAlertStop` applies as usual).
- **Anti-knife crash guard:** Before placing (on `/order`), the bridge checks TWS's live ask. If the ask is already more than
  `entryLimitMaxBelowPct` (`3.0%`) *below* `limit_price`, price has already crashed through the level and the order is refused
  with `422 below_level` (if TWS returns no live quote in time, the check does not block the order).
- **Time in force:** `GTD`, expiring after `entryLimitValidSec` (default `600` seconds = 10 minutes), `outsideRth` as configured.
  When IB cancels it unfilled at `good_until`, `/orders` labels it `"expired unfilled at HH:MM:SS New York"` and frees the alert.
- **No chase:** `/chase` refuses a resting limit entry with `409 not_chaseable` ("cancel it and buy now instead"), so a resting
  EMA bid can never accidentally be turned into a market chase. `/cancel` and `/sell` (once filled) work identically to any click order.

## Stop guard for clicked orders (`order.watchStop`, 2026-12-17)

IBKR Paper (and thin extended-hours tape when a `STP LMT` gets jumped) can occasionally leave a clicked order's child `SELL STP LMT` stuck in `PreSubmitted` even after price trades well below the stop (observed 2026-12-16 on `LIDR` #358: stop `$1.08 / $1.04`, trading at `$1.04–$1.05` for 6+ minutes).

With `"watchStop": true` under `order` in `config.json` (off by default):

- **Strictly stop rescue only:** The bridge opens a live quote stream once a clicked order fills with a working stop (`stopPct > 0`). It **never** touches or chases take-profit, **never** moves or trails stops, and **never** runs `runOverBand` or `earlyCut` on clicked orders.
- **Trigger & grace:** Only fires if (a) a trade prints at or under the stop, (b) both bid and ask drop at or under the stop (catches odd-lot extended-hours drops without firing on a wide spread), or (c) the stop partially fills. After a **1.5 s** grace (`Math.max(auto.stopGraceMs, 1500)`), if IBKR's own stop still has not filled and the bid is `<= stop`, the bridge cancels the stuck stop (confirmed cancelled first — one sell order at a time) and sells at `bid − sellOffsetPct`, walking down every `auto.resellMs` until flat.
- **Stays out of your way:** If IBKR's own stop fills normally during grace, if the bid bounces back above the stop before grace ends, or if you cancel the stop by hand in TWS, the bridge sends nothing (and releases the quote stream when the stop is gone). Tagged `source: "click"` in `auto_watch` / `auto_sell` journal lines.

## Chase

For a buy that has not filled because the price ran away from it. `POST /chase { order_id }` moves it, once per click:

- New limit = TWS's ask at the click (a quote read, below; 0.8 s at most for the first answer) + `limitOffsetPct`, rounded like every buy limit.
- The cap is the one a new order has, against the order's own alert price: more than `maxChasePct` above it and nothing is sent ("the ask 0.5310 + 1% is 6.2% past the alert (the limit is 3%)", code `chase`).
- A chase only moves the limit up. If the new limit is not above the current one, nothing is sent (`no_change`).
- The exits move with the buy, so the bracket keeps its distances: the take-profit is worked out again from the new limit; so is the stop, when it came from `stopPct`. A stop that came from the alert stays where it is. An exit that has already ended in TWS is left alone.
- The quantity stays what it is. A change never carries more shares than TWS last reported for that order (so an order you made smaller by hand in TWS is not made bigger again).
- At most `order.maxChases` chases per order (`chase_limit`), and none within 300 ms of the last change to the order (`too_soon`).
- It needs what an order needs: TWS connected and online, not halted, `enabled`, `paperOnly`. The daily order count, the ticker's duplicate window and `maxNotionalUsd` do not apply: it is the same order and the same shares.

Which buys: one the bridge placed today (New York date) that is still working with something left to fill. A filled buy is `already_filled`; a cancelled one, or one being cancelled, is `already_done`. A stop entry or resting limit entry (`entry: "stop"` / `"limit"`) is never chased while it works (`not_chaseable`, before any other check).

How it is sent: a change to an order is the whole order again under its own id, with the new price. A chase is up to three such messages, in this order: **the buy, then the take-profit, then the stop**. The buy goes first because its price is what the click is for, and because of what a failure part-way leaves: the buy at its new limit with an exit still at its old, lower price, which is a bracket with a wider stop or a nearer target than intended, never one whose stop sits above the buy.

When something goes wrong:

- A message cannot be sent (the connection): the ones before it stay sent, the ones after it are not tried, `/orders` shows exactly that, and the answer says which leg is where (`send_failed`).
- TWS refuses a change: that leg goes back, on the book, to the price TWS still has, and `error` on the order says what TWS said. A refused change is not a refused order: nothing is cancelled. If it was the buy's change that was refused, the answer is 502 `tws_refused`; the exits may have taken theirs, and `/orders` shows where they are.
- The buy fills while the chase is on its way: TWS refuses the change to the buy (it has filled) and may take the changes to the exits. The answer is then a normal one with `status: "Filled"`, the limit the buy really had, and the exits where TWS has them, which can be a little higher than a bracket built from the fill would have them.
- Nothing is sent a second time, and nothing is moved back on its own. The next click is a whole new chase from where things stand.

`sent` in `/orders` holds the current prices and `sent.first_limit`, `first_take_profit`, `first_stop`, `first_stop_limit` the ones the bracket was placed with. The current prices also follow TWS's own report of an order, so a buy you drag in TWS is chased from where you dragged it.

## Sell

For getting out now. `POST /sell { order_id }` sells what that order bought and still holds:

- Limit = TWS's bid at the click (a quote read, see "A quick order on a running stock"; 0.8 s at most for the first answer) − `order.sellOffsetPct`, rounded down to the tick. It is a marketable limit: it should fill at the bid, and the limit is the worst price accepted.
- Quantity = what the order still holds by the bridge's book (bought, less what its take-profit, its stop and earlier sells have sold), and never more than **the account's position in that stock, read from TWS at the click**. If TWS does not report the position within 1 s, nothing is sent (`no_position`). If the account holds none, nothing is sent (`nothing_to_sell`). With several accounts in one login the smallest position counts.
- It never adds a second way out next to one that is working:
  - **The bracket's exits are alive** (the usual case): no order is added. The take-profit leg is moved down to the sell limit. It fills, and TWS cancels the stop with it, as it does when a take-profit fills at its target. `via: "take_profit"`.
  - **The exits are gone** while shares are held: one plain `SELL LMT` (`DAY`, `outsideRth` as configured) for the held quantity. `via: "new_order"`.
  - **A sell is already working** (you clicked before and it has not filled): that same order is moved to the new bid − offset. It moves down only (`no_change` otherwise), not within 300 ms of the last move (`too_soon`), and at most `order.maxChases` times (`chase_limit`).
- If the buy is only part-filled and still working, its unfilled rest is cancelled first, and the sell waits (1.5 s at most) for TWS to confirm that. TWS may take the exits with the buy or keep them for the shares that filled; the bridge gives it a moment (0.25 s) to say which, then moves the take-profit (for the filled quantity) or places the sell order, as above. If the cancel is not confirmed in time, nothing is sold and the answer is 504 `cancel_pending`: click again.
- If only a stop is left (no take-profit in the bracket, or it was cancelled by hand), the stop is cancelled first and confirmed cancelled before the sell order goes in, so the two cannot both sell.
- **One sell order at a time (2026-12-04).** A stop that has triggered is a working sell order itself, and a take-profit moved under the market beside it is a second one for the same shares: TWS takes one leg's fills off the other only after they have happened. So a stop that may be live is cancelled, and confirmed cancelled, before anything is moved under the market; then the order is looked at afresh and only what is still held is sold. "May be live" is: it has sold part; or, for a sell of everything, TWS reports it `Submitted` (a stop that waits is `PreSubmitted`); or, for the exit watch's sell of everything, the bid stands at or under its price, or (2026-12-06) that sell's own limit would: the bid less the offset at or under the stop's price, as when a kept trade is sold with the bid 1% over its raised stop, where the sell's own fills could print at the stop and trigger it. A stop that still waits is left standing (a click's Sell above it, and the chase of a passed-over take-profit). If TWS does not confirm the cancel in 1.5 s nothing is sold (`cancel_pending`) and the next try goes on from there; with nothing to sell the sell is refused before the stop is touched. Once the watch's sell has taken the stop out, that sell goes on until nothing is held, whatever the bid does: there is no stop to go back to.
- A halt does **not** block `/sell` (or `/cancel`), and neither does `enabled: false`: getting out is always possible. It needs TWS connected and online, and `paperOnly` holds. The daily order count does not apply.

When something goes wrong, nothing is sold twice and the book does not claim a sell TWS does not have: a refused move puts the order's price back on the book; a refused new sell order is cancelled once by its id, so the book ends with TWS's own word on it, and the next click can place another. The answer is 502 `tws_refused` with TWS's words.

Each item of `/orders` has `held_qty` (what a sell would sell) and, once Sell was clicked, `exit`: `{ via, order_id, qty, limit, first_limit, bid, reprices, sent_at, status, filled_qty, avg_fill_price, exit_pct }`. `status`, `filled_qty` and `avg_fill_price` are those of the order doing the selling; `exit_pct` is its average price against the buy's average fill (negative = sold lower).

What the bridge cannot know: shares you sold by hand in TWS. Its book still counts them as held, and the position check is what stops a second sale. If you close a position by hand, cancel that bracket's take-profit and stop in TWS too: an exit left working on a position that is gone is the one way this setup can go short, and the bridge cannot see that one (see the next section for the ones it can).

## Quick order (2026-12-07)

The operator: "to be able to execute an order fastly, with any selected ticker, so I don't have to use TWS ui when
trading manually". The dashboard's quick-order strip (at the foot of the 📐 sidebar, for the ticker selected on the page)
sends `/order` with `{ ticker, quick: true }`: the same bracket as a card's Buy, with no alert behind it.

- **The price is TWS's live ask, read at the click.** That ask stands where the alert's price would: the limit is the
  ask + `quickLimitOffsetPct` and the exits are worked out as for any click. With `entry: "stop"` the buy waits
  `entryStopPct` over the ask for `entryValidSec`.
- **No live ask, no order** (`504 no_ask`, or `502` when TWS refuses the snapshot): there is no alert's price to fall
  back to, whatever `askFallback` says.
- **It has to say so.** A body that only lacks `alert_price` is the bad request it always was; with `quick: true` the
  body may not carry `alert_price`, `alert_stop`, `alert_at` or `alert_id`.
- **Every rail of `/order` holds**: enabled, the halt, `paperOnly`, TWS connected and online, the day's count of clicks,
  the ticker's duplicate window, `maxShares`, `maxNotionalUsd`. There is no alert to be stale or used up. The order is a
  click's (`source: "click"`, `stage: "manual"` from the page): the exit watch does not tend it, and the automation
  leaves the ticker alone while it works or holds shares.
- The order's note says where the price came from: "no alert behind it: priced from the live ask 2.52".

### A quick order on a running stock (2026-12-11)

The operator, after OBAI ran from 0.30 to 0.39 while one buy after another was refused: "It's impossible to buy if
stock is moving quickly … I need to buy it if I'm trying to do so". That minute's log had three causes, and each has
its change:

- **The ask was an old one.** TWS answers a new quote request first with the price it kept from the last time the
  stock was asked for, and the live one follows a moment later: the second buy was priced from 0.3046, the ask of 16 s
  before, with the market at 0.39, and could not fill. On the `auto_quote` lines of the days before, TWS's first ask
  differed from the settled one 135 times in 177, 47 times by more than 3%. A **quote read** now opens a plain stream,
  waits for the first price of the side it wants (0.8 s at most) and takes **the last price heard in the 0.35 s after
  it**, then closes the stream. Every click's ask and bid are read this way (Buy with `priceFrom: "ask"`, the quick
  order, Chase, Sell), so a click answers about a third of a second later than before. Each read is a `quote_read`
  log line (`ticker`, `side`, `price`, `first` = TWS's first answer, `ticks`, `ms`): how far `first` stands from
  `price` is what the settle time is tuned by.
- **The click after a cancel was "a duplicate".** The ticker's 10 s window counted an order that had already been
  cancelled, so four clicks were refused. A clicked order after one that TWS has reported `Cancelled` with nothing
  filled now goes through at once. A cancel TWS has not answered yet still holds the window (that buy can still fill),
  and so do an order with a fill, one TWS refused and one that could not be sent. The automation's buys keep the whole
  window.
- **The chase was held to 3% of where the order started.** A quick order has no alert to have run past: its
  **Chase** goes to the live ask + `quickLimitOffsetPct` however far that is (25 chases had been refused with "29.2%
  past the alert"). What holds it is the dollars: the buy keeps its shares, and a chase that would make it cost more
  than `limits.maxNotionalUsd` is refused (`422 too_large`, "Cancel it and buy again"). `order.maxChases` counts as
  before. An alert's order is unchanged: its buy and its chase stay within `maxChasePct` of the alert's price.

`order.quickLimitOffsetPct` is the quick order's own offset over the ask, for a stock that moves more than 1% in the
time an order takes; without the key it is `limitOffsetPct`. Not yet seen on a real TWS: how often the 0.35 s catches
the live price (read the `quote_read` lines after the first session).

## Automation

The operator's rule (2026-11-28), run by the bridge itself. It is switched in the dashboard's TWS panel: **Off**, **Watch only** or **On**. The switch is kept in `state.json` next to `config.json`, so a restart comes back in the mode it was in (the start-up lines say which).

**What it buys.** Every POP alert that passed the script's volume test (a yellow POP: stage `pop`, not `weak`) whose alert time is inside one of the day's ranges, `auto.windows` (by default one: 04:00 to 05:00 New York time, which is 14:00 to 15:00 in Tashkent in winter and 13:00 to 14:00 in summer). For each, the same order a click on **Buy if ≥** sends, with the automation's own numbers: a `BUY STP LMT` that triggers `auto.entryStopPct` (5%) above the alert's price, limit `auto.entryStopLimitPct` (1%) above the trigger, the range's `amountUsd` ($400) worth of shares, with a take-profit `auto.takeProfitPct` (20%) above the trigger and a stop `auto.stopPct` (10%) under it (the stop's own limit `auto.stopLimitOffsetPct`, 3%, lower). The buy waits `auto.entryValidSec` (5 minutes) and never past the end of its range; then IB cancels it. The exits stay.

**The ranges of the day** (the operator, 2026-11-28: "multiple groups of time ranges"). Each range has its own start, end, dollars a buy and budget:

```json
"windows": [
  { "start": "04:00", "end": "05:00", "amountUsd": 400, "budgetUsd": 2000 },
  { "start": "07:30", "end": "09:00", "amountUsd": 200, "budgetUsd": 2000 }
]
```

The times are New York's, so a range stays where it is in the US session when the clocks change there (the start-up line and the dashboard show them on your clock too: the second one above is 17:30 to 19:00 in Tashkent in winter). The ranges of a day may touch and may not overlap. A range's number of trades is `budgetUsd ÷ amountUsd`: 5 in the first above, 10 in the second.

**How it gets out when the trade goes well** (the operator's choice, 2026-11-28: "I would prefer 1 and 2"). The take-profit order is for **half** the shares (`auto.takeProfitPortion` 0.5, rounded down); the buy and the stop are for all of them. Then, as the price moves:

1. **The stop goes to the entry.** Once the bid has been `auto.stopToEntryAtPct` (10%) above what the shares cost, the stop is moved up to that cost. A trade that was up 10% no longer ends 10% down.
2. **Half is sold at +20%** by the take-profit order, in TWS, as any take-profit is.
3. **The other half trails.** After the take-profit has sold, the stop of what is left stands at the cost at least and follows the highest bid `auto.trailPct` (20%) under it, never down. It is moved only when it would rise by 1% or more, and at most every 2 s. The bid and not the trade: one stray print far above the market would lift a trail for good, over the bid, and sell the position at once; a stray print does not move the bid.

The bridge does the moving: each move is one stop order changed in TWS (a `stop_moved` line). What TWS does to a full-size stop when a half-size take-profit beside it fills is not something IB documents for a bracket like this: it may shrink the stop, leave it, or cancel it. The bridge gives TWS 0.7 s to say, then makes the stop fit what is held whichever it was: its price moved, its size cut to what is held, or, when it is gone, one new stop order placed for what is held (`stop_placed`; it is the order's stop from then on). A stop cannot be put at or above the bid (it would sell at once), nor within 1% under it: when the price is already under where the stop should stand, that counts as the stop being due, and the rule under "When it sells" takes over. The same holds for any moment in which no stop order is working (TWS took it and the new one is not in yet): the place the stop should have is watched by the bridge itself until an order stands there.

A stop is never made larger than TWS last said it was, and never for more shares than the account holds (the position is read from TWS at every move): a stop you cut by hand stays cut, and when the account holds none of the shares, no stop is put on them. A stop you cancel by hand is left alone for good: before the take-profit has sold anything that is any cancelled stop; after it, one that was still working three seconds after the take-profit's last fill and is gone later (TWS takes a stop away with the fill itself, not seconds after). The log says `stop_by_hand`.

With `takeProfitPortion: 1` and `stopToEntryAtPct: 0` none of this happens: the plain bracket, take-profit and stop for all the shares, as a click's is.

**How many.**

- **Only buys that fill count against a range**: `budgetUsd ÷ amountUsd` of them (5). A buy that ends with nothing filled does not count; a trade that has closed still does.
- **At most `auto.maxWaiting` (5) buys waiting at once**, whatever has filled. A waiting buy that fills or ends frees its place, and the next yellow POP is bought.
- **When a range has had its trades, its buys that are still waiting are cancelled** (the operator: "stop when 5 of them filled (and cancel the rest)"; an `auto_range_full` line). Waiting buys can fill in the same moment, before that cancel reaches TWS: a range can end with more trades than its budget pays for, by `maxWaiting − 1` at most (4 more of $400 by default). The budget is what the rule aims at, not a hard limit; the hard limits are the size of one order (`limits.maxNotionalUsd`) and `auto.maxOrdersPerDay`.
- One trade per ticker a day, over all ranges, and never a second order on a ticker that has any order working or held, clicked ones included. A ticker whose waiting buy ended unfilled can be bought on its next POP.
- First come, first served: alerts are decided one at a time in the order they arrive.
- At most `auto.maxOrdersPerDay` (60) buys placed in a day, filled or not, over all ranges. Clicked orders and the automation's are counted apart, each against its own limit.

**What it leaves alone.** A gray (weak) POP; every other stage; an alert outside every range; an alert priced under `auto.minPrice` ($0.50: the operator's floor, and where the commission on $400 is at its 1% cap each way); an alert that reaches the bridge more than `auto.maxAlertAgeSec` (60 s) after it fired (after a lost connection, say); an alert it has already decided (the server replays the last minutes after a reconnect).

**The two conditions** (the operator, 2026-11-29, both off unless `config.json` sets them). Measured first on 76 days of our own bars (`apps/api/scripts/research/ema-vwap/signal_hours_study.py`, its README): of eleven things known at the alert, two sorted the trades the same way in both halves.

- **The size of the pop**, `auto.minRanPct` (the operator's: 12). The alert's `ran` is how far the run's high was above its basis at the POP; the script sends a POP from 10%. The pops between 10% and 12% took profit first on 29% of their trades, the bigger ones on 45%. A POP under the setting reads "skipped: the pop is 10.8% above its basis (it needs 12%)", code `small_pop`.
- **The stock's relative volume**, `auto.minRvol1` (the operator's: 12000). This is the RVol 1m of the dashboard's Momentum list (the last minute's volume against the stock's average minute, in percent), which the server's alert stream carries for a stock that is on that list. At 12,000% and over the trades took profit first on 49%, under it on 24%. A POP under the setting reads "skipped: the stock's RVol 1m is 4,300% (it needs 12,000%)", code `low_rvol`. **A stock that is not on the list has no such reading and is bought as before**: the rule cannot judge it. The script's own RVol (`rvol1`, since script v50) is in every decision's log line beside it, on another scale; once there are enough of both, a threshold on the script's figure can cover every stock.

Both are asked after the hours, the alert's age and the price floor, the pop's size first. A POP skipped by either leaves its ticker free: a later, bigger POP of the same stock is bought. Every decision's log line has the readings whether or not a rule is set (`ran_pct`, `on_list`, `list_rvol1`, `rvol1`, `rvol5`), so a morning without the rules still shows what they would have done.

**The Bollinger filter** (the operator, 2026-11-29, on charts with the band drawn: "I want it to be enabled now, not to wait"; `docs/vwap-setup.md` §22.12 has the measurement). The script (v51 and later) sends two readings of the band (20, 2, on the 1m closes) with every POP: `bbw`, how wide it stood three candles before the POP candle (upper line to lower, in percent of its middle), and `bbo`, where the POP candle closed against its upper line (percent; above 0 = over it).

- **`auto.maxBandWidthPct`** (the operator's: 9.6). A POP out of a band wider than that is skipped: "the band was 14.2% wide before the pop (the limit is 9.6%)", code `wide_band`. On the measurement's candles the pops out of a band over 9.6% wide lost in both halves, and the ones under 6.8% made the money; `6.8` is the strict setting. Since script v52 the chart draws such a POP orange instead of yellow, by the script's own last input ("POP: a pop out of a Bollinger band (20, 2) wider than this % is drawn orange", 9.6 by default): that number only colours the mark and this one only decides the buy, so change both together.
- **`auto.needCloseOverBand`** (off). A POP whose candle closed at or under the upper line is skipped, code `under_band`.

**An alert that carries no reading is not bought while one of these is set**: "the alert does not say how wide the band was (script v51 must be in the 1-minute alert …)". So after setting one, the 1-minute alert in TradingView has to run script v51; until it does, every POP reads that line and nothing is bought. They are asked last, after the pop's size and the RVol, the width first. A skipped POP leaves its ticker free. Every decision's log line carries `bb_w` and `bb_over` whether or not a rule is set.

**The spread rule, `auto.maxSpreadPct`** (the operator's: 5, since 2026-12-04). When a yellow POP's alert comes, its stock's bid and ask are asked of TWS at once (a quote stream, closed with the answer), beside the queue, so the POPs of one candle's close are read side by side. A POP that has passed everything else waits for its own quote, about three quarters of a second and never more than 1.5 s, and is skipped when the two stand further apart than the limit: "the spread is 17.09% (bid 0.9100, ask 1.08; the limit is 5%)", code `wide_spread`; then the rule is gone through once more, so a buy that filled during the wait counts. With no quote (TWS not connected, no data, one side only) the POP goes through, and its decision reads `spread_pct: null`. A POP another rule skips does not wait. With `auto.logQuotes` the same reading is the `auto_quote` line: no second one is taken. The operator's first paper day of the live plan (2026-12-03) had MKZR's buy waiting with the bid at 0.91 and the ask at 1.08, and EHGO and GP bought across 5–7%; on the logged quotes of three days the six buys over 5% were four stops and two flat, none a winner, and a 3% limit would have cut two runners (`apps/api/scripts/research/ema-vwap/README.md`). The spread is the one at the alert: the buy can fill up to 15 minutes later, across another. It is the POPs' rule; the BK channel does not ask it.

**When it sells.** Most of the time the take-profit or the stop simply fills in TWS. For each position it bought, the bridge also keeps a live quote open and acts in two cases:

1. **The take-profit was passed over.** A trade prints at the take-profit's price or above it while the take-profit has not filled. After `auto.tpGraceMs` (1.5 s), if it still has not filled, the take-profit's own shares (half the position) are sold at the bid, **as long as the bid is above what the shares cost**. A take-profit does not sell at a loss: if the bid is back at or under the buy's average price by then, nothing is sent and the order is left to its own exits. Once that half is sold the chase is over (`target_sold`): the other half is not sold, it is the trailing stop's.
2. **The stop is due and has not sold everything.** A trade prints at the stop's price or under it, or the stop has sold part. After `auto.stopGraceMs` (1 s), if shares are still held **and the bid is still at or under the stop** (or the stop has sold part), they are sold at the bid. From that first sell on there is no price it will not sell at. If the bid is back above the stop by then, nothing is sent: the print did not hold.

One print starts the wait, and one print can be a stray one, which is why the bid is asked again at its end. When nothing is sent, the log says `cleared`, and only a new trade can start the wait again. The stop outranks the take-profit: a position whose take-profit was passed and whose price then falls to the stop is sold by the stop's rule, under cost too.

A sell here is exactly what a click on **Sell** sends: never more than the order holds, never more than the account holds. A sell of everything (the stop due, or your click on Sell) goes through the take-profit order only when that order is for at least what is held; the automation's is for half, so for its orders both exits are cancelled first and one sell order for everything held goes in. A passed-over take-profit is the one case where only the take-profit order is moved, for its own shares. While shares are left it is moved down to the new bid every `auto.resellMs` (2 s), as often as it takes (the take-profit's only while the bid is above cost); `order.maxChases` does not cap it, and its moves do not use up your own clicks on Sell. It only chases exits that exist: a take-profit or a stop you cancelled by hand in TWS is yours to have cancelled. A position kept past the end of its range, or over a halt, is still watched: getting out is never switched off.

**Switching it off.** Off, Watch only (from On) and **Halt** each cancel the automation's buys that are still waiting with nothing filled: a buy that filled after the switch would be a buy after the switch. Orders you clicked are not touched, and neither is anything that holds shares: positions keep their exits and the watch.

**Watch only** runs the whole rule and places nothing: every decision is logged and shown as "would place" with the prices. Since nothing fills, each such buy is held as if it were waiting until the time it would have stopped waiting, and takes a place and its ticker for that long; so a watch-only morning shows the most buys the rule could have had out, not a guess at fills. It asks nothing of TWS, so it works with TWS closed and says nothing about the switches, the connection or the account; the two limits on an order's size (`limits.maxShares`, `limits.maxNotionalUsd`) it does apply, so a buy On would refuse for its size is not shown as one it would place.

**The rails.** Each buy goes down the road a click's does, so every rail of the bridge holds: `enabled`, the halt switch (it stops the automation's buys too; its sells go on), TWS connected and online, `limits.maxShares`, `limits.maxNotionalUsd`, the ticker's duplicate window, one order per alert. Three settings of your clicks are the automation's too, because there is one of each: `order.sellOffsetPct` (how far under the bid a sell sits), `limits.maxShares` and `limits.maxNotionalUsd`. With the default `maxShares` of 500, $400 buys nothing under about $0.80 a share: such a POP is refused (`too_many_shares`) and shows as "failed", in Watch only too. Its orders always work outside regular hours, whatever `order.outsideRth` says: its first range is before the open. On top of them the automation has its own lock, `auto.paperOnly` (default `true`): it places nothing on an account that is not a paper one, also once `paperOnly` has been switched off for your clicks. Like `paperOnly`, it can only be changed by hand in `config.json`.

**Where the alerts come from.** The bridge listens to the pnldash server's alert stream itself (`GET /api/tv/feed`, a read-only stream of the 📐 setups), so it works with the dashboard closed. The dashboard sets that up the first time you pick Watch only or On: it asks the server for a token that opens that stream and nothing else, and hands it to the bridge, which keeps it in `state.json` (owner-only, git-ignored, never logged). The token lasts 30 days; an open dashboard renews it by itself. Orders still go from this Mac to TWS and nowhere else.

**What it needs.** This Mac awake, TWS logged in, the bridge running and the 1-minute TradingView alert active before a range starts. If the alert stream is down, the panel says "Alerts: not connected" and nothing is bought; the bridge keeps trying.

**What it does not do.** It does not close a position at the end of its range or of the day (the exits are `GTC` and stay in TWS). It does not re-enter a ticker or average, and it moves a stop only as the exit rule above says. It does not judge the alert beyond yellow or gray. It does not know about shares sold by hand in TWS: its book still counts them as held; when its own sell keeps finding that the account holds none (three times over 20 s), it stops watching that order and says so on the order.

**Known limits.**

- **A position kept overnight is on its own after a restart.** The bridge rebuilds its book from today's log only. Start it on a later day and a position the automation bought earlier is no longer on the book: not watched, not counted against the budget, not shown. Its take-profit and stop are still working in TWS; it is yours to manage there.
- **Decisions are made one at a time.** Each buy waits up to a second for TWS's first word before the next alert is decided, so the fifth of five alerts of the same second goes out a few seconds after the first. The log has the alert's time and `placed_at` for every order.
- **The exit watch needs live quotes.** One real-time quote stream per position, from the market data this TWS login has. Without it (a `no_quotes` or `quotes_silent` line) a passed-over take-profit is not seen; a stop that sold part still is.
- **A buy that fills in part and then ends keeps a take-profit sized for the whole.** The take-profit is half of what was ordered, not of what filled. What TWS does with a bracket's exits when the buy ends part-filled is its own (it may cut them to what filled); the watch fits the stop, not the take-profit. Rare (a $400 order), and worth a look in TWS when it happens.
- **The moved take-profit and a triggered stop can both be working for a moment.** They are one bracket, and TWS cancels the one when the other fills; the bridge's own net cancels a sell order left working on an order that holds nothing (see the next section).

### The BK channel

A second channel beside the POPs', the operator's (2026-12-01): "it must be within 10 candles only after the yellow POPs; it must be below its POP alert; exit rule can be the same as POP", and "BK should not replace POPs, it should work in parallel, as a second profit channel". Built that day to watch (`auto.backWatch`), then to buy at their "lets build it then" (`auto.backBuy`), with their rule "POP should be green candle only" for the BKs (`auto.backNeedGreenPop`); then, after research 4n ("we need to improve winrate and avarage profit"; "nice. Let's add them"), with the buy at the line and its own exits. With `auto.backWatch` on and the automation on Watch only or On, each BACK alert (stage `back`, not `weak`) is decided in this order:

1. its own time is in an open range and it reached the bridge in time (`outside_hours`, `late`), and it has a price at or above `auto.minPrice` (`no_price`, `under_min_price`): the POPs' hours and floor;
2. it came within `auto.backMaxCandles` candles of its POP (`far`; `no_since` when the alert does not say);
3. the bridge heard a yellow POP of the stock today before it, and that POP is the one it follows: no more than its `since` plus two minutes back (`no_pop`). A BACK whose POP came while the bridge was not running is skipped for that reason;
4. its price is under that POP's alert price (`above_pop`);
5. its POP's band was no wider than `auto.backMaxBandWidthPct` (`wide_band`, also when the alert carries no reading);
6. with `auto.backNeedGreenPop`, its POP's candle closed green: the alert's `body` above 0 (`not_green`, also when the alert carries no `body`, which needs script v54);
7. the BK channel has not taken the stock today (`ticker_done`) and has not taken the range's number, `budgetUsd ÷ amountUsd` (`day_full`). Both counts are the channel's own: a BK it would have bought, and a buy of its own that has filled or still waits, count; one that ended with nothing filled gives its place and its ticker back. A POP's trade of the same stock, or a range full of POP trades, does not stop a BK, and a BK stops no POP (the POP channel's one trade a ticker, its waiting places and its range-full cancels leave the BK's orders out).

**The 3-minute BK (2026-12-02).** The operator moved the 1-minute alert to 3-minute candles for the BK measured in `apps/api/scripts/research/ema-vwap/bk_close_study.py` and `tf_switch_study.py` (any BK, bought only when its 3m candle closed above the basis, with the POP's exit; with the 3m POP the best of the two channels together, a replica on three days): "lets build this". Four switches make it, all on in their file: `auto.backAnyPop` (gray POPs' BKs too, so a gray POP is remembered and its BACK judged), `auto.backNeedClose` (only `at close` BACKs, script v55; bought from that close), `auto.backExit` `"pop"` and `auto.backPerTicker`. The gap test of step 3 counts the alert's own candles (its `candle_tf`, 3 minutes on the 3-minute alert: `since` + 2 candles); with `backNeedClose` step 4 asks the level the BACK touched to be under its POP's price (the close may be back over it). The POP channel is unchanged: it buys yellow POPs from whichever alert sends them.

What passes, with `auto.backBuy` on and the automation On, is bought at once: a limit `auto.backLimitPct` over the line the BACK touched, or over the live ask when the ask is under the line (from the alert's price when TWS gives no ask in time, and the order's note says so), for the range's dollars, good till `auto.backValidSec` later (IB cancels it then, never past the range's end), never more than `auto.backMaxChasePct` above the BACK alert's price (`chase`, a skip). With the ask over the line the buy waits at the line for the price to come back, and ends unfilled if it does not. Its exits are its own, measured from the line (or the ask under it), not from the limit: the take-profit for all the shares at `auto.backTakeProfitPct`, the stop at `auto.backStopPct`. The POP's exit watch tends the position as it does a POP's (a take-profit traded over and not filled, a stop due and not sold: it sells at the bid); with the take-profit for all the shares there is no part left to trail. Its orders are orders of the automation with `asked.stage` `"back"`: the automation's daily order limit, every rail of the bridge, a switch away from On and a halt apply to them as to a POP's. Otherwise (Watch only, or `auto.backBuy` off) it is written as `would_place` with what it would send, priced from the alert's price.

With `auto.logQuotes` the stock's bid and ask are read after each BK's decision like a POP's (the `auto_quote` line), and with `auto.saveCandles` a BK's stock gets its candle file like a POP's, and so does a gray POP's stock. It needs script v53 in the 1-minute alert with "BACK fires at: The touch of the basis" (and the BACK's "% above the basis" at 0 to fire at the line itself), and v54 for the green rule.

Everything it decides is in the log (`auto_decision`, one line per yellow POP while it is not off; `auto_back`, one per BACK the BK channel judged) and in `GET /auto`, which the dashboard's panel shows.

### The day's money

For a first real account of $1,500 (the operator, 2026-12-03: "keep POP and BK separately, with one big range and 1500 daily total", then, measured in `apps/api/scripts/research/ema-vwap/live_start_study.py`, "Let's build it, keep running paper but with this new limits, so it simulates the live account"). A real account that small is a cash account (under $25,000 a margin account may day-trade 3 times in 5 business days), and a cash account buys with settled cash only: what a sale brings back settles the next business day. Two settings, off by default:

- **`auto.cashUsd`**: the most the automation spends in a New York day, POPs and BKs together. Spent = what today's buys that filled cost (their shares at their average price) + what each position from an earlier day held, at cost, when the helper first saw it today; that one counts the whole day even once sold. A sale gives nothing back the same day. A buy still waiting counts for nothing, as for the ranges: the study found counting them cost most of the profit (the first POPs of a bunch held all the money for their 15 minutes while the better ones passed). A buy that does not fit in what is left is skipped, `no_cash` ("$1,200 of the day's $1,500 is spent: a $300 buy does not fit"); when a fill leaves too little for the smallest range's buy, the buys still waiting, both channels', are cancelled (an `auto_cash_full` line) and `GET /auto`'s `blocked` reads `no_cash`. Several waiting buys can still fill in the same moment, before that cancel reaches TWS, and spend more than the limit (none did in the replica's four days, with 15 waiting at once). Watch only fills nothing, so it spends nothing: the limit is seen at work On (on the paper account first). The book holds only today's orders after a restart: a position from an earlier day counts while the helper has run since it was bought.
- **`auto.checkCash`**: before each buy, On, TWS's "SettledCash" for the account (the smallest of the login's accounts, in US dollars) is read (`reqAccountSummary`, one reading, then cancelled) and a buy it does not cover is skipped, `no_cash` ("the account's settled cash is $280: a $300 buy does not fit"), as is every buy while TWS does not say within 2 s. It sees what `cashUsd` cannot: losses, positions kept overnight, clicks. Every reading is a `tws_cash` log line and the last is in `GET /auto`'s `money`. On a paper account it reads the paper account's own (large) figure.

The operator's file since 2026-12-03, the live plan run on paper: one range 04:00–16:00 New York, $300 a buy, 5 trades ($1,500), the POPs only (`backBuy` off; the BK channel still writes down what it would buy), `cashUsd` 1500, and `checkCash` off on paper (the paper account's summary carries no "SettledCash" line in US dollars, so with it on every buy read `no_cash`; it is for the real account). Since 2026-12-04 also `maxSpreadPct` 5 and the exit all the shares at +20% with the stop left at −10% (`takeProfitPct` 20, `takeProfitPortion` 1, `stopToEntryAtPct` 0: with the take-profit for all the shares and no move to the entry the exit watch leaves the stop where the bracket put it; it still sells at the bid when the target trades and does not fill, or when the stop is due and has not sold).

### The take-profit's size in TWS

The automation's take-profit is for a part of the shares (`auto.takeProfitPortion`). On 2026-12-03 TWS's order list showed such take-profits at the buy's whole size (the helper had sent 67 shares; TWS listed 0/270), and a take-profit that fills by itself at that size sells everything at the first target. So:

- every order's size as TWS itself reports it is written down, a `tws_qty` line at its first report and at every change (`qty` = TWS's, `was` = what the helper took it to be);
- a take-profit of the automation that TWS reports larger than the part it was sent for is sent again with its own size (`tp_resized`: `from`, `to`, `when`), 0.4 s after the report: once while the buy waits and once more after it has filled, never while a sell is working through that order, and never for a clicked order (its take-profit is for all its shares). TWS's answer follows in the log: a `tws_qty` line with the size it then has, or `change_refused` with its words (a note on the order: the take-profit stays as TWS had it).

If the log shows TWS keeping the larger size after both tries, the part has to be sold another way (the exit watch already sells it at the bid when the target trades and the take-profit has not filled): that is not built.

### Sold more than bought (2026-12-04)

On the paper account that day the stop of VRAX triggered and sold 300 of 502 shares; a second later, with 202 left and the bid under the stop, the exit watch moved the take-profit down to sell them, as it was built to. The stop was still working for the same 202: the take-profit sold 202 and the stop 38 more in the same second, 540 sold for 502 bought, and the account was left **38 shares short**, with the helper believing it was flat. TWS had been cutting each leg by the other's fills all along (the `tws_qty` lines show it), but only after each fill.

Since then a sell never goes out beside a stop that may be live (Sell, "One sell order at a time"), and the helper says so if it ever happens again: when an order's sells have filled for more than it bought, an `oversold` line is written (`bought`, `sold`, `short`) and printed in the helper's window in capitals. The helper buys nothing back: the position is closed by hand in TWS.

**A take-profit that is going can carry no sell (2026-12-07).** LVWR's stop was due; the bridge cancelled the stop so
that its sell could go alone, and TWS cancelled the take-profit with it (the bracket's two exits are one group),
confirming the stop a hundredth of a second before the take-profit. The sell was sent through the take-profit all the
same, TWS answered "Cannot modify a filled order" (code 104), and the sell went out as a new order two seconds later, at
the watch's next look. Now a take-profit that reads `PendingCancel` is never chosen to carry a sell: the sell waits for
TWS to confirm it gone (as it does for a take-profit that is too small) and goes out as an order of its own in the
same pass. The same day's other lesson is IB's, not the bridge's: that sell (limit 1.89 with the bid at 1.93) came back
with notice 2161, its limit capped by IB at 1.95, over the bid; it rested there for 21 seconds until a buyer came. It
filled above the stop this time; in a faster fall a capped sell can wait while the price leaves.

### Kept past the take-profit (2026-12-06)

The operator, 2026-12-05, on charts where a stock went on climbing along the upper Bollinger line after its +20%: "what if we check before exitting at +20%, if it above the bb upper row keep running?", then "when price reaches the 20% and above the bb upper row, we move stoploss … and keep running", and "lets build it with +10%". Measured first (`apps/api/scripts/research/ema-vwap/pop_run_exit_study.py`, five days of the plan's own trades on the helper's saved candles: +$268 as set, +$596 with this rule; +$83 against +$319 counted the hard way; one week, so the paper run is the measurement).

With `"runOverBand": true` in `auto` (and the take-profit for all the shares, `takeProfitPortion` 1), for every POP the automation holds:

1. **The band.** Three seconds after each of the band's candles ends (3-minute ones unless `runBandMinutes` says otherwise), TWS's own candles of that length of the stock are read (one history request, every session, two days of them) and the Bollinger band is worked out on the last finished one as the chart draws it: 20 candles, 2 deviations, the basis an EMA of the closes. Each read is an `auto_band` line: `candle`, `close`, `basis`, `upper`, `target` (the take-profit's price) and `over` (is that price over the upper line).
2. **Out of the way.** While the take-profit's price stands **over** the upper line, and once the bid has come up to +10% (`runStopPct`; a trade that never gets that far never has its take-profit touched), the take-profit order is moved up to +100% (`runCeilingPct`): one order changed, a `target_moved` line and `auto_run` `open`. The window says "its take-profit 3.16 stands over the band's upper line 2.56: left open (the order waits at 5.26)". Not when the price is at the take-profit already (it is filling), and not without a live bid.
3. **Back.** The order goes back to its first price (`auto_run` `back`, with the `why`) when a later candle leaves the band at or over that price, when no band could be read for two candles, when the bid is back at the price the exits were measured from (the gain is gone), when the stop is gone, when the helper can no longer see the price get there (no live bid for 10 s, or a later candle whose high shows the price was there while the trade was not kept), when the take-profit began to fill as it was being moved out, and **before the helper stops** (Ctrl-C, or the Terminal window closed: it puts every such take-profit back first, waits up to 3 s for TWS, and names any it could not put back). Moved back with the price already over it, it sells there at once: what a take-profit left at that price would have done.
4. **Kept.** A trade at the first price, or over it, while the take-profit is out of the way, **with the bid at +10% or better**, is the trade being kept (`auto_run` `kept`): the stop is moved up to +10% of the buy's trigger as any stop is moved (`stop_moved`, `auto_stop` with `why: "run"`). A print up there with the bid under +10% keeps nothing (`print_ignored`, once): one print over a market that is not there is not the price having got there. If the bid is already too near +10% for a stop order to stand there, no order goes in, and a bid under it is the stop being due: sold at the bid.
5. **Sold.** A kept trade is sold at the bid, everything it holds, when a candle of the band's **that finished after it was kept** closes under its own band's upper line: `auto_watch` `band_exit` (`candle`, `close`, `upper`), then the usual `sell` through the take-profit order, moved down every `resellMs` until it has sold, at any price. When that sell's limit would sit at or under the raised stop, the stop is cancelled first and confirmed cancelled ("One sell order at a time"); with the bid well over the stop it is left standing until the sell has filled. Until then the stop at +10% and the take-profit at +100% stand in TWS, and either may fill by itself. A candle counts as finished when it had ended as the candles were asked for, and when TWS's answer does not hold the candle that had just ended (no trade in it, or its history running behind) a kept trade's band is read once more 20 s later.

With the take-profit's price **at or under** the band, or with no band to read (fewer than 20 candles, no answer from TWS), nothing is changed: the plain exit, all at +20%. BKs and clicked orders are never touched by it.

**The band's candles (`runBandMinutes`, 2026-12-08).** The rule was built on 3-minute candles, the alert's own. On the helper's real days (`research/ema-vwap/pop_real_scan.py`: the alerts it heard, its own candles, today's rules) the band on 2-minute candles was the one change of the exit ahead on both sets of days and both counts: +$375 against +$303 at five a day on 12-02 → 12-07, +$718 against +$626 with the two days before; fourteen kept trades, four sold higher, three a little lower, one of them (LICN) most of the difference. The operator: "Let's replace the current one with this and use this new one"; `"runBandMinutes": 2` in their file. Everything of the rule moves with the candle: the read 3 s after each 2-minute candle's end (five requests in ten minutes for a position, where it was three and a third), the band of the last 20 of them, the two candles without a read after which a take-profit goes back (four minutes), and the close that sells a kept trade. The "never worked" cut keeps its 3-minute candles whatever this says. **Requests to TWS in ten minutes, five positions:** the band on 2-minute candles 25 (on 3-minute ones 17; a kept trade is asked for twice a candle while TWS's history runs behind), the cut's own at most 10, the delta watch at most 20, and the two candle savers up to 20 each while they have work. No pacing refusal has been seen in the logs so far ("pacing" in a `tws_error` message is the thing to look for); if one comes, the delta watch and the fine candle saver are the ones to switch off first. An independent review before the merge found the band's own path sound at 2 and 3 minutes and three faults in the cut's first budget (requests spent too late to be judged, a cap where there had been none, a request at every trade's start); all fixed and tested.

What to know about it:

- **It is the helper that sells a kept trade.** If the helper is not running (stopped, the Mac asleep, TWS gone), a kept trade has its stop at +10% and its take-profit at +100% in TWS and nobody sells it at a close under the band. A start on the same New York day takes it up again as it finds it (the far take-profit and the raised stop are read back from the log, and so is the word that it was kept); on a later day it is not on the book at all (the first of the known limits above). A trade kept so near +10% that no stop order fitted there yet is not left like that when the helper stops: its take-profit goes back to its first price.
- **If the helper dies without its Ctrl-C** while a take-profit is out of the way for a trade not kept yet, that trade is left with its first stop (−10%) and a take-profit at +100%, until the helper starts again the same day and puts it right. Look at TWS after a crash.
- **A take-profit moved by hand** in TWS, to any price but those two, is left where it was put, and the rule is over for that order (`auto_run` `by_hand`).
- **TWS refusing the move** three times ends the rule for that order (`auto_run` `gave_up`, a note on the order, not an error); the take-profit stands at its first price. Whether TWS takes a sell limit that far over the market is the first thing to learn on paper.
- **Fast moves.** A stock that goes from under +10% through +20% between two quotes is sold at +20% by the take-profit, as before: the order could not be moved in time. And the band is one candle old for the few seconds after a candle's end.
- **Halt and the switch do not stop it.** Like the rest of the exit watch it goes on for as long as the helper holds the position.

### Exits IB holds (2026-12-11)

IB sometimes answers the take-profit of a bracket, a moment after its buy has filled in more than one part, with **"Order
held while securities are located"** (code 404): for an instant the exit was for more shares than the account held, IB
took it for a short sale, and holds it. Six paper orders had the message by 2026-12-11. In every one of the four where
the price then reached the stop, the stop did not sell (two that day were sold by hand 17% under the buy; in one of them
IB cancelled both exits three minutes after the buy and the shares were held with no exit at all). The held
take-profit itself is a live order: on four of the six a Sell click moved it to the bid and it filled. The operator,
asked whether the helper should only warn or also repair: "Warn and repair please".

- **The warning.** The order's error reads `NO WORKING STOP: IB holds the exits of order N TICKER …` at once (the card's
  order line shows it in red) and the same line is on the console; an `exits_held` log line. A second message about the
  same bracket leaves the warning as it is.
- **The repair, for an order placed by a click**, 1.5 s later and then every 2 s for a minute until it can be done: once
  the buy can add no more shares, the bracket's take-profit and stop are cancelled, TWS's word on both is waited for,
  the account's position is read, and a stop and a take-profit **of the bridge's own** (no parent) go in at the
  bracket's prices, as one one-cancels-all group of the "reduce" kind (what one sells is taken off the other, as a
  bracket's exits behave). They are for what the order still holds by the book (what a held exit sold while it was
  being cancelled is off it), and never more than the account holds less what the stock's other orders hold. A held
  exit that sold a part and was then cancelled stays on the book as a sell order that is over, so a fill of it that
  TWS reports late still counts.
- **"Sent anew" is said only of a stop TWS has reported working** (`Submitted` or `PreSubmitted`, within 5 s): the
  order's line then reads `IB held the bracket's exits: sent anew for N, stop …, take-profit …`, with an
  `exits_working` log line after the `exits_repaired` line that was written before the two orders went out. A later
  Sell click moves that take-profit as it would the bracket's. If TWS refuses the new take-profit, the stop stands and
  the order says it has no take-profit.
- **From its first cancel on it ends in one of three ways**: a stop reported working; an order that holds nothing (the
  warning comes off, `exits_settled`); or `NO WORKING STOP: … Sell it by hand`, with an `exits_repair_failed` line,
  when TWS is silent about the new stop ("Check its stop in TWS"), refuses it, the account shows none of the shares, a
  cancel answers "it has filled", or the tries run out. A cancel TWS never answers is asked again on every try (its
  "no such order" settles it); if it still is not confirmed the warning says to sell **in TWS**, because the
  helper's own Sell waits for that cancel.
- **What it will not do.** Nothing while the buy can still fill. Nothing once **Sell was clicked** on the order (asked
  on every try): the order is the operator's from there, a sell that IB then cancels is not placed again, and the price
  a Sell moved the take-profit to is never sent anew as a take-profit; the order says the exits were not sent anew,
  and that it has no stop when its stop is already cancelled. Nothing under an exit that has begun to sell. Nothing a
  second time: exits of its own that IB holds again get `… again, after they were sent anew. Sell it by hand`, also
  when the message comes in the same instant as TWS's word on the new stop, and also after a restart.
- **It keeps no other click waiting.** The cancels and the two new orders go out in the queue every Sell and Chase goes
  through; the wait for TWS's word on the new stop is outside it. A Sell clicked in that time is served at once and
  ends the repair.
- **Afterwards.** A stop of such an order that ends without having sold and without the bridge having asked for it
  (IB cancels held exits itself; the bridge remembers every cancel it sends) raises `NO WORKING STOP: the stop of order
  N TICKER is gone … Sell it by hand`, and so does an error from TWS about the stop that was sent anew. If a held exit
  reports a fill after TWS had called it cancelled, the exits sent anew are for more than is held: they are cancelled
  and the order says it has no stop. When the order holds nothing any more the warning comes off. A later copy of IB's
  message does not take the warning's place (TWS's line is an `order_held` log line, which a restart does not read as
  the order's error).
- **A restart resumes nothing.** The order comes back saying what is true then: "They were not sent anew before the
  helper was restarted", or, if it stopped between sending the new exits and TWS's word, `NO WORKING STOP KNOWN: …
  Check its stop in TWS`. Orders that come back with exits of the bridge's own, or with the warning, are known again
  as orders IB held exits of, so a stop of theirs that goes is still said.
- **An order of the automation** gets the warning only: while TWS keeps its stop, the exit watch sells at the bid when
  that stop is due and has not sold, which is what saved one such order on 12-07. Once IB cancels the stop the watch
  reads it as taken off by hand and does nothing, and the order says `NO WORKING STOP: the stop … is gone`.
- **IB holding an exit is not a change refused.** The message can come a moment after a chase or a Sell's move of that
  exit: the book keeps the price that was sent (TWS has it), where before it was put back.
- **Not yet seen against a real TWS:** that IB takes the new pair without holding it too, that the group cuts one
  order by the other's fills as a bracket does, and how quickly IB confirms the cancel of a held exit. The first held
  bracket after this change is the test; its log lines say what happened. Two independent reviews before the merge
  found the ways an order could read "sent anew", or still promise it, with no stop standing, and a sell at a Sell
  click's price that the repair could have placed again by itself; they are the points above, each with a test in
  `test/repair-exits.test.ts`.


### A buy that triggers and does not fill (2026-12-08)

The automation's buy is a stop-limit over the market: it triggers when its price trades and then stands in TWS as a limit order 1% over that. Most fill in the same second. One that does not has been jumped over (or IB has capped its price: notice 2161), and from then on it can fill only as the price comes back down to it, which is the breakout failing. The operator, after a paper day of five trades all over within four minutes of their buy: "working with first POP seems very dangerous. We need to find better way avoiding such fake breakouts", and of this rule "let's build" it.

With `"entryUnfilledSec": 15` in `auto`: a buy of the automation that TWS reports `Submitted` (a waiting stop is `PreSubmitted`; `Submitted` is that order triggered and working as a limit) with nothing filled, and still so 15 seconds later, is cancelled: a `cancel` line with `why: "triggered and nothing filled in 15 s"`, an `auto_unfilled` line (`trigger`, `limit`, `secs`) and a line in the window. The stock is free for its next POP, as after any buy that ended unfilled.

**What it leaves alone:** a buy that has filled anything (it is a position, with its bracket), a buy that has not triggered (IB's own time ends that one), a clicked order, a BK. With TWS not connected nothing can be cancelled; it is asked again when TWS is back. A buy found triggered at a start counts its seconds from the start.

**Why 15.** The paper account's first twenty buys (2026-12-03 → 12-08), by the seconds from `Submitted` to the first fill:

| Filled after | Buys | In profit | Net at $300 |
|---|---|---|---|
| under 2 s | 12 | 4 | −$112 |
| 9.6 and 9.9 s | 2 (RETO +22.1%, EZGO −2.2%) | 1 | +$59 |
| 17.7 to 47 s | 4 (FGL, JZ, PARA, GP) | 0 | −$124 |
| 182 and 205 s | 2 (LVWR −9.7%, UPLD +18.0%) | 1 | +$25 |

At 15 seconds the last six would have been cancelled: five losers and one winner, about $99 better over the four days. At 5 seconds RETO, the best trade of its day, would have gone too. Twenty buys: the number is a setting, to be read again as the fills accumulate (the seconds are in the log: the parent's `order_status` `Submitted` and its first `fill`).

### A second alert for the data (2026-12-10)

The operator wants an entry measured on real 1-minute POPs (bought at once when the POP candle's volume delta is 20% or
more, otherwise after the first green candle with 20% over the POP's price: `research/ema-vwap/pop_delta_entry_study.py`),
and the delta needs TWS's 5-second candles around each of them. So a 1-minute POP alert runs beside the 3-minute one, and
the automation must not trade it: "yes, let's do that".

With `"popCandleMinutes": 3` in `auto` the automation decides only on alerts of 3-minute candles. A POP of any other
candle is written down (`auto_recorded`, with the alert's readings) and that is all the automation does with it: no
decision, no quote asked, no order in any mode, no trade of its stock used up, no count, and the BK channel neither
remembers it nor judges a BACK of that candle. For a yellow one the two savers are told: the stock's one-minute candles
(`saveCandles`) and the 5-second candles of the hour around the alert (`saveFineCandles`, one request a POP, about 56
minutes after it). The console says so once a day, at the first such POP.

The order of things matters: the helper must be running with this setting **before** the second alert is created in
TradingView. Without it (`0`, the default) every yellow POP in a range is bought, whichever alert sent it.

**The plan on the 1-minute alert (2026-12-12).** The operator trades by hand on the 1-minute chart and asked to drop the
3-minute alert ("Can I remove 3min timeframe and alert, and use only 1min tf?"), with the automation kept on Watch only
for the data. With the 3-minute alert gone and the setting still at 3, nothing would be decided any more: no quote read
at an alert, no candles for a stock whose POPs were all gray, no BK lines. So their file has `"popCandleMinutes": 1`:
the plan and the BK channel judge the 1-minute alert's POPs and BACKs (in Watch only they write down and place nothing).
The collectors that follow a yellow POP whatever the plan decides had been fed only by POPs of another candle; since
this change every yellow POP of the plan's own candle is told to them too, before it is decided (`onYellowPop`): the
5-second candles of its hour and the delta entry watch, which takes 1-minute POPs only. What changes in the log: a
1-minute POP is an `auto_decision` line (a gray one an `auto_alert` line with `weak: true`), no longer `auto_recorded`,
so a reader of the real 1-minute POPs must take both kinds (`research/ema-vwap/pop_delta_entry_study.py --real` and
`delta_entry_log.py` read `auto_recorded`). The plan's own numbers (the buy over the POP candle's high, the hours, the
floors) were chosen on 3-minute POPs and are not measured on 1-minute ones: its "would buy" lines on this alert are
data, not a tested rule.


### The delta entry watch (2026-12-11)

The operator trades the 1-minute chart by hand with the seconds' delta under it (`apps/web/src/tv/rvol-delta.pine`) and
put a rule to the automation's POP: "when yellow POP closes we check it's green delta and if it's greater than 20% we
try to enter as we do now, otherwise we wait for the green candle to get a green +20% delta but above the pop price and
enter there", the second candle one that "must break out the alert candle (above the wick)". On a replica of five days
with the chart's own numbers it came out a little ahead of the plan when the second candle is bought at its close
(`research/ema-vwap/pop_delta_entry_study.py`: +$530 against +$438 on 14 and 15 trades), which is too few to switch the
automation on. So it is a second channel that watches first ("Let's do it"), beside the plan, which goes on untouched.

With `"deltaEntryWatch": true` in `auto` (and `popCandleMinutes` naming the candle the automation trades, so that the
1-minute alert's POPs are written down and not bought), for every yellow POP of the 1-minute alert between 04:00 and
16:00 New York that passes the plan's own floors (`minPrice`, `minRanPct`, `minRvol1` on the list):

1. **The POP candle's seconds are read from TWS** (1-second candles of trades, every session: the candle and two
   minutes before it) and its net is worked out as the chart's pane counts it: each second that traded counts whole as
   bought or sold by its close against the traded second before it (by its own open when the two are equal, by the side
   before when that says nothing either), and the net is taken as a share of the candle's volume. On a hot candle (the
   alert's `rvol1` at 1,000% or more) a single second with over half of the volume counts for neither side, as in the
   pane. A second without a trade is no slice, but TWS writes it flat at the last trade's price, which is what the first
   traded second after it is set against, as the pane sets it against the last trade however long ago. A candle of TWS
   that closed more than 1% from the alert's price is not the alert's candle (an alert heard a minute late) and is not
   judged.
2. **At `deltaEntryCutPct` (20) or more: "would buy" as the plan does**: the trigger `entryOverHighPct` over the POP
   candle's high, with the plan's `maxTriggerGapPct` and `maxSpreadPct` (one quote read). A line, and no more: whether
   that buy would have triggered and filled is for the replay of the saved candles to say.
3. **Under it the stock is followed** for `deltaEntryWaitMin` (15) minutes, and not past 16:00 New York, on a plain quote
   stream. Two seconds after each minute's end, a minute that traded, whose last trade stands over the POP candle's high
   and that is not plainly red by the stream's own prices has its seconds read;
   the first one that is green, has a net at the cut or more and closed over that high is **"would buy at its close"**
   (its close, a limit 1% over it, and the ask as it stood). A wide spread there is no buy and the following goes on.
   No such candle by the end: `no_breakout`.

Every step is an `auto_delta_entry` log line and a line on the helper's console ("delta entry ABCD …"); the seconds read
are kept in `logs/delta-entry/<New York date>/<TICKER>-<the POP candle's end, hhmmss>.json`. A stock has one buy at a
close a day; a "would buy as now" does not use the stock up (it may never have filled), and a later POP of a followed
stock is read too.

**What it costs TWS.** One history request a POP judged and one a candle read, no more than 15 in any ten minutes, five
of them kept for POPs (IB allows 60 for everything; past that the POP or the candle is written down as `busy`, and a
following that ends with a candle unread says so: `no_breakout` / `unread`); one market-data line a stock followed, five
at most at once (`too_many` past that). When TWS's connection drops, its quote streams are gone: every following ends
with an `error` / `no_stream` line and is not taken up again. **What it does not do:** it places, changes and cancels nothing in
any mode; it has no hand on the automation's counts, ranges or money; a restart forgets the stocks it was following
(their POPs get no last line) and remembers the day's judged alerts and buys at a close from the log.

**To check on the first days.** TWS's delta is not TradingView's by construction (another feed): the measured rule used
the chart's numbers. Set the `share` of the first days' lines against the pane (`research/ema-vwap/pane_delta_probe.pine`
reads it for a given minute) before trusting either branch. Whether a buy at a candle's close fills near that close is
what `ask` and `ask_within_limit` are written down for.


### The delta watch (2026-12-07)

The operator, with the seconds' volume delta under the chart (`apps/web/src/tv/volume-delta-seconds.pine`), watching
their own paper trades: "delta is working as a cheat-code", "appeared bearish divergence and price dropped". On five
days of the plan's trades a divergence in the take-profit's place was ahead of the plan and level with the band exit
(`research/ema-vwap/pop_cvd_study.py`, tables 6 and 6b: 25 trades, the one-minute delta standing in for the seconds').
Asked what the helper should do with TWS's 5-second candles, the operator chose **Watch only**. With
`"deltaWatch": true` in `auto` (`src/delta.ts`, `src/delta-watch.ts`):

- **What is read.** For every order of the book that holds shares, the automation's and the clicked ones, five seconds
  after each 3-minute candle's end: TWS's 5-second candles of the last hour (a read of its price history, as the candle
  savers'; no market-data line).
- **The delta.** Each 5-second candle counts whole as bought when it closed over its open, as sold when it closed under
  it; one that closed where it opened goes by its close against the one before, then as the one before went (the chart
  indicator's rule, at a slice of 5 seconds). A 3-minute candle's delta is the sum.
- **What is written.** One `auto_delta` line (`what: "candle"`) for each finished 3-minute candle from the buy's own
  candle on: its prices, shares, delta, the delta's size against the ten candles before (`times`; 2 and more and red is
  `big`), the signs it shows, and where the trade stood (`gain_pct`, `best_pct`, `in_profit`, `up10`).
- **The signs**, each the price up while the delta is down: `green_red` (a green candle with a red delta),
  `green_big_red`, `high_red` (the highest high since the buy made or met again, within 1%, on a red delta),
  `weaker_high` (that high met again on under half the delta of the candle that made it).
- **"Would sell."** The first time a sign appears that the research sold on (`weaker_high` or `high_red` once the trade
  has been 10% up; `green_big_red` while it is in profit) a line says so (`what: "would_sell"`, the `rule`, the candle's
  close as the `price`, `gain_pct`), and the helper's window prints "auto EVRL delta (watching only): would sell at …".
  Once a rule an order. When the order holds nothing any more, `what: "ended"` lists what it would have sold at.
- **Inside the candle** (the same day, after CHGA: bought at a spike's top and stopped 94 seconds later, all inside
  one 3-minute candle; the operator: "we should somehow exit the trade earlier if red deltas are rising"). Each read
  also works out, slice by slice, where the buy's own candle stood as the buy filled (`at_fill`: its delta so far,
  against the usual size of the ten candles before) and the first moment after the buy at which the forming candle's
  delta was red and twice that usual size, what the chart's indicator draws bright red: one `what: "bright"` line an
  order, with the seconds since the buy and the price then. It is known at the next read, not as it happens. A trade is
  read once more ten seconds after it has ended, so one that lived inside a single candle still leaves its seconds and
  that line; `ended` carries both.
- **The candles are kept**: `logs/delta/<New York date>/<TICKER>-<order id>.json`, the 5-second candles of the whole
  trade (rewritten at each read), so the idea can be measured on the seconds it was seen on.
- **It sells nothing, and nothing waits for it.** It has no way to an order: it is given the order list and the candle
  read, no more. It asks for at most 20 reads in ten minutes (a third of what IB allows for all history requests), so
  the band's reads, which do decide an exit, are never crowded out: six positions are read at every candle; with more,
  each in turn. After a restart a trade already held is picked up, its fill time from the day's log; a buy older than
  the hour TWS gives is marked `partial`.

### The "never worked" cut (2026-12-08)

The operator, after a week of stops: "I'm trying to cut loss earlier as possible, so they don't hurt the profitable
ones", then, of the one early exit that stood ahead of the plain stop in the replica's week
(`research/ema-vwap/pop_early_exit_study.py`), "yes, lets build it". With `"earlyCut": "sell"` (or `"watch"`) in `auto`,
for every POP the automation holds:

1. **The candles.** Three seconds after each 3-minute candle's end the stock's 3-minute candles are read from TWS: the
   band's own read when `runOverBand` is on with 3-minute candles (one request serves both), else one of its own.
   With the band on other candles (`runBandMinutes` 2 or 5) each read of the cut's is a request more, so it asks
   only when a sign is possible (the bid stands at or under the cut's close in the 45 seconds after a candle of
   the trade's ends), and at most ten times in ten minutes over all the positions; past that the candle is let go
   (`auto_cut_failed` `busy`, one line). The band's reads decide an exit and are never held back. The trade's candles run
   from the candle the buy filled in, that one whole and the one still forming among them, when the helper saw the buy
   waiting and TWS stayed connected (to the helper, and to IB's servers) until the fill: `from: "fill"` on the
   `watching` line. For any other buy (a fill heard of after TWS was away, a position found at a start) they run from
   the candle the buy was placed in, `from: "placed"`: what the trade did before the helper saw it still counts, and a
   spike before the fill may count too, which can only make the trade read as one that worked.
2. **Worked.** Once a high of those candles, or a trade the quote stream showed, has been `earlyCutUpPct` (3%) over
   what the shares cost, the trade has worked: an `auto_cut` line `worked` (`best_pct`, and `best_candle`, the candle
   the high is in, null for a trade off the stream), and the rule is over for that order.
3. **The sign.** A trade that has not worked, whose candle that has just ended closed more than `earlyCutUnderPct`
   (3%) under that cost. Each candle judged is one `auto_cut` line `candle` (`close`, `close_pct`, `best_pct`, `sign`).
   A candle is judged once, within 45 seconds of its end, and only if it ended after the helper took the order up: a
   candle TWS gives late, a candle with no trade in it, and one that ended while the helper was not running are let
   go (the next candle is judged as any other). When the answer does not hold the candle that has just ended and the
   bid stands under the cut's close, the candles are asked for once more 20 s later.
4. **"sell".** Everything the order holds is sold at the bid, at once and at any price, the sell moved down every 2 s
   until nothing is held: `auto_watch` `cut`, then `auto_sell` lines with `why: "cut"`; the order reads "never worked,
   selling at the bid" on the dashboard. It is the watch's own sell, so one sell order at a time holds: the stop stays
   where it is while the sell sits over it, and is cancelled first when the sell's limit would sit at or under it or
   once it has triggered. The price falling through the stop meanwhile does not hand the sale to the stop's rule.
5. **"watch".** Nothing is sold and no order is touched: one `auto_cut` line `would_sell` (`close_pct`, `bid`,
   `bid_pct`, `held`) and a line in the window, once for an order. The trade's own fills afterwards say what the cut
   would have saved or cost.

**What it leaves alone.** A buy still working for a part of its shares (until it is over), a trade whose stop or
take-profit is not as it was placed (moved, cancelled or part-filled: `auto_cut` `left`, the trade is the operator's),
one that is being sold already (the watch's sell or a clicked Sell), one whose stop is due (the stop's own sell comes
first), a BK, a clicked order, and everything once the helper is stopping.

**A restart while a sell is resting** (the cut's, as any sell of the watch) leaves that sell where it is in TWS, the
take-profit order at the sell's price, and nothing re-prices it: look at the position in TWS before stopping the
helper while it says "selling at the bid".

**Why "watch" exists.** On the replica's five days (11-30 → 12-04) the cut was ahead of the plain stop; on the POPs the
helper itself passed on 12-02 → 12-07 (`research/ema-vwap/pop_real_replay.py`) it was behind: six losers lost less, and
three winners were sold on their first dip. Thirty trades; not shown either way. On "watch" every real trade adds a
graded case at no cost. The same replay found the stop at −15% losing on those days, so `stopPct` is not part of this.

An independent review before the merge found four ways the first version could judge the wrong candle or miss that a
trade had been up (a candle given late, a high in the candle still forming after a restart, a fill heard of after TWS
was away, an order id met in the day before's log), and a second look found a spike before the fill reading as
"worked"; all are fixed and tested (`test/early-cut.test.ts`).

## What the bridge does on its own

Reading aside (what the display groups show, an order's status and fills, the open orders when it connects), the bridge sends TWS nothing without a click, with three exceptions, plus what the automation sends while it is switched on (the buys and sells listed under "Automation", for its own orders only). Each of the three is a cancel of an order the bridge itself placed, sent once per order id, and logged:

1. **A bracket whose leg TWS refused, or that could not be sent whole, before the buy filled** is cancelled (`order_cleanup`), so a buy is never left working without the exits you clicked for.
2. **A sell order of the bridge's own that TWS refused** is cancelled by its id (`sell_cleanup`), so the book ends with TWS's word on it and the next Sell can place another without risking two.
3. **A sell order left working on an order that holds nothing** is cancelled (`exit_cleanup`). When an order has sold everything it bought (through its take-profit, its stop or a Sell) and its buy can add no more, no sell order of that order may stay working: it would sell shares that are not there. TWS cancels the other exit of a bracket itself when one fills. The bridge gives it 1 s to do so; a take-profit, a stop or a Sell order of that order that is still working then is cancelled. This also runs when the bridge connects (after a restart, or a reconnect), 1 s after the connection, on the book as rebuilt from the log and corrected by what TWS reports.

About the third:

- It is never done to an order that still holds shares, nor while the order's buy is still working (shares to come need their stop). It sends a cancel and nothing else.
- While such an order is working and TWS has not confirmed the cancel, the order's item in `/orders` has `loose_exit: true`, and `note` says what was cancelled and why ("order 1000 holds nothing any more (100 bought, all sold) and its stop order 1002 was still working 1000 ms later: the bridge cancelled it"). TWS's answer ends it: the order shows Cancelled, or TWS says it has no such order (it then reads `Inactive`), or that it cannot be cancelled because it is already Cancelled or Filled.
- The cancel is sent once. If `loose_exit` stays `true`, TWS has not confirmed it: look at that order in TWS.
- It goes by the bridge's book. Shares sold by hand in TWS are still "held" for the book, so an exit left behind by a position closed by hand is not found by this.

## To try on the paper login, in market hours

The tests run against a fake TWS. These are the things only the real one can confirm; each is one or two clicks on the paper account, with `logs/<today>.jsonl` open.

1. **A chase changes a working bracket.** Place a buy well under the market, click Chase. In TWS the buy, the take-profit and the stop should each show the new price, same ids, no new orders. In the log: a `chase` line, and no `change_refused` after it.
2. **TWS reports a changed order back.** After that chase the answer should come in well under a second. If every chase or sell answers only after a full second, TWS is not sending its report (`openOrder`) for changes: the order has still gone out, but the bridge is waiting for a confirmation that does not come, and that wait needs changing.
3. **A hand-made change is followed.** Drag the working buy to another price in TWS. `/orders` should show that price in `sent.limit` within a moment (an `order_open` line in the log).
4. **Sell through the take-profit.** Let a small buy fill, click Sell. The take-profit order should jump to bid − 2% and fill, **and the stop must show Cancelled** in TWS right after. This is the one to watch. Then look in the log for an `exit_cleanup` line: there should be **none**, which means TWS cancelled the stop itself. If there is one, the bridge's net did it after 1 s (the stop is gone either way, and `/orders` shows a `note`): the sell works, but the stop sat alone for that second, and it is worth knowing that a moved take-profit no longer takes its stop with it.
5. **The same without a click.** Let a take-profit fill at its target, or a stop fill, on another small order: the other exit should go at once, again with no `exit_cleanup` line. `loose_exit` in `/orders` should never be seen `true` for more than a moment; if it stays, TWS has not confirmed a cancel the bridge sent, and that order needs a look in TWS.
6. **A part-filled buy.** Hard to make on purpose (a buy for more shares than the ask shows, in a thin stock). Click Sell while part is filled: note in the log whether the exits were cancelled with the buy (`order_status` lines for both legs, `Cancelled`) or stayed, and at what quantity TWS shows them.
7. **The position line.** After a fill, click Sell and look at the `sell` line: `position` should be the shares TWS shows for that stock. A `no_position` answer means TWS did not answer the positions request within 1 s.
8. **Bid and ask in time.** In the pre-market and in regular hours, click Chase and Sell on a thin stock: `no_ask` / `no_bid` means no live quote came within 0.8 s (or the data is delayed: delayed quotes are not used).
9. **Sell with the exits gone.** Cancel a filled buy's take-profit and stop by hand in TWS, then click Sell: one new `SELL LMT` should appear and fill; a second click while it works should move that same order, not add one.
10. **A buy that fills as you chase it.** Not something to stage; when it happens, the answer says `Filled` and `/orders` shows the exits where TWS has them. Check them against TWS once.
11. **A restart with orders open.** Stop the bridge while a filled order's exits are working, start it again: `/orders` should show the same order, and nothing should be cancelled (no `exit_cleanup` line), because the order still holds its shares.
12. **`priceFrom: "ask"` and its fallback.** With `"priceFrom": "ask"`, `/preview` an alert: `price_from` should be `"ask"` in market hours. Outside them, or on a stock with no live data, it should be `"alert"` with the note "no live ask from TWS in 800 ms: priced from the alert".

The stop entry, all of it built against a fake TWS. For a stop that does not trigger at once, send an `alert_price` some 5–10 % above the stock's price (the trigger is 3 % above that). Set `"entryValidSec": 60` for the duration of these tries.

13. **The time format is taken.** `/order` with `"entry": "stop"`: the answer should be `PreSubmitted` (or `Submitted`), not `502 tws_refused`. In TWS the buy should show type `STP LMT`, time in force `GTD`, and an expiry one minute ahead in your local time. The `order_placed` line carries `good_till_date` exactly as sent (`YYYYMMDD-HH:MM:SS`, UTC). A refusal naming the date, or an `order_note` line about a time zone (TWS's warning 2174, for one), means the format needs changing: say what TWS wrote.
14. **A `STP LMT` buy with exits attached.** In TWS the take-profit and the stop should hang under the stop buy as one bracket, inactive until it fills; three orders, ids in a row.
15. **What a waiting stop reports.** The buy's `order_status` lines and `/orders` `status`: `PreSubmitted` is expected; `Submitted` works the same. Anything else, note it.
16. **What TWS says at expiry.** Wait out the minute. Expected: `order_status` lines `Cancelled` for the buy and both exits, then an `entry_expired` line, and `/orders` showing `note` "expired unfilled at … New York". Note any `order_note` line that comes with it (code 202?), and the time of the `Cancelled` line against `good_until`: the note needs it no more than 2 s early. If the status is another word (`ApiCancelled`, `Inactive`), there is no note, though the alert is still freed.
17. **A trigger already passed.** Send an `alert_price` some 3 % under the price, so the trigger is at the market: does it trigger at once and fill up to its limit, or does TWS refuse a buy stop that is not above the market?
18. **The pre-market.** In the pre-market, with `outsideRth` on, place one whose trigger the stock is likely to reach: does it trigger outside regular hours? TWS may say a stop does not trigger outside them, in an `order_note` line or in its order window.
19. **Triggered and filled.** When one fills, check it against a normal buy once: the fill price against `trigger` and `limit`, the exits at the prices `/orders` shows, and Sell moving the take-profit as usual.
20. **The bridge not running at expiry.** Place one, stop the bridge, start it again after `good_until`: does `/orders` show it `Cancelled`, or still `PreSubmitted` (TWS did not report on it at the connection)? In the second case its alert stays taken until TWS says something.
21. **A trigger moved by hand.** Drag the buy's trigger in TWS: `/orders` should show the new `sent.trigger` (an `order_open` line with `prices.trigger`).

The automation has never run against a real TWS (2026-11-28). Its buy is the stop entry of points 13 to 21; what is new is everything around it. On the first mornings, with the switch on **Watch only** first and then **On**:

22. **Watch only hears the alerts.** Before 04:00 New York the panel should say "Alerts: connected". Each yellow POP of a range should appear in the panel's list within a few seconds of the alert, as "would place" with its prices; gray POPs only raise the count. `auto_decision` lines in the log, no `order_placed`.
23. **On places the buy.** The list says "placed", TWS shows the `STP LMT` bracket, the card shows the order with an "auto" tag. Note the seconds between the alert's time and `placed_at` in the `order_placed` line: that is the whole delay (TradingView, the server, the bridge).
24. **The waiting places, and the range's end.** With five buys waiting, the next yellow POP should read "skipped: 5 buys are waiting already"; after one fills or expires, the next is bought. When the range's last trade fills (the fifth, by default), the buys still waiting should be cancelled in TWS within a moment (an `auto_range_full` line with their ids, `cancel` lines with `why`), and later POPs read "skipped: 5 of 5 trades filled in this range". Note how many filled in the end: more than five means some filled before the cancel reached them, which the rule allows.
25. **A quote stream per position.** After a buy fills, an `auto_watch` line with `what: "watching"`; no `no_quotes` or `quotes_silent` line after it. If there is one, TWS is not giving this login live data for that stock and the take-profit cannot be watched (the stop's own fills still are).
26. **The take-profit passed over.** When a price runs through a take-profit without filling it: an `auto_watch` line `tp_crossed`, then, with the bid still above what the shares cost, an `auto_sell` about 1.5 s later, the take-profit order in TWS moved down and filled, the stop cancelled by TWS. With the bid back under cost: a `cleared` line and nothing sent. Note how often `tp_crossed` appears at all on a paper account, and whether the take-profit had in fact filled by itself in that second and a half.
27. **The stop jumped.** When a stop triggers and its limit is passed: `auto_watch` `stop_due`, an `auto_sell` about 1 s later (the bid still at or under the stop), then one every 2 s moving lower until `what: "flat"`. A `cleared` line here means a print at the stop that the bid did not follow: check in TWS whether TWS's own stop triggered on it. In TWS the moved take-profit and the triggered stop may both show as working for a moment (they are one bracket: when one fills TWS cancels the other); check that the shares sold never exceed the shares bought and that no order is left working afterwards.
28. **Halt.** Press Halt while a position is held: no new buy, and the watch still sells.

   The exit rule (half at the take-profit, the stop to the entry, the rest trailing) has three things only a real TWS can show. They decide whether the order is built right, so look at the first trade that gets that far:

   a. **The bracket with a half-size take-profit is accepted.** In TWS: the buy and the stop for all the shares, the take-profit for half, one bracket. A refusal shows as "failed" in the panel with TWS's words.
   b. **The stop moved to the entry.** After a trade 10% above the fill: a `stop_moved` line, and in TWS the same stop order (same id) at the fill price. If TWS refuses the change: an `auto_stop_failed` line with its words.
   c. **What TWS does to the stop when the half sells.** This is the unknown. After the take-profit fills, look at the stop in TWS and at the log within the next second: an `order_open` line for the stop with half the quantity (TWS shrank it), nothing (TWS left it: the bridge's `stop_moved` then cuts it, `from.qty` the full size), or an `order_status` `Cancelled` for it (TWS took it away: the bridge's `stop_placed` follows). In every case, a second after the fill TWS should show exactly one stop, for exactly the shares still held. Tell me which of the three it was.
   d. **The trail.** As the price runs on: `stop_moved` lines, each at least 1% higher than the one before, none lower; and when it comes back, the stop sells what is left.
29. **A restart inside a range.** Stop the bridge and start it again: it should come back in the same mode, list the day's decisions, buy none of them twice, and take up the positions it holds (`auto_watch` `watching` again).
30. **The end of a range.** A buy placed in the last minutes should show a `good_until` at the range's end (05:00:00 New York for the default one), not later.
31. **The two conditions.** With `auto.minRanPct` 12 and `auto.minRvol1` 12000, the panel's rule line should end with "the pop 12%+ above its basis · RVol 1m 12,000%+ for a list stock". A yellow POP whose `ran` is under 12 should read "skipped: the pop is …% above its basis (it needs 12%)"; one on a Momentum-list stock with a low RVol "skipped: the stock's RVol 1m is …% (it needs 12,000%)"; one on a stock that is not on the list is bought whatever its volume. In the log every `auto_decision` should carry `ran_pct`, `on_list`, `list_rvol1` (a number for a list stock) and, since script v50, `rvol1` / `rvol5`: after a week or two those lines are what the script's own RVol threshold is read from.
32. **The Bollinger filter.** With `auto.maxBandWidthPct` 9.6 the start-up line should end "…the band no wider than 9.6% before the pop", and the panel's rule line should name it. Before script v51 is in the 1-minute alert every yellow POP should read "skipped: the alert does not say how wide the band was (script v51 must be in the 1-minute alert …)" and nothing is bought. With v51 in the alert: a POP's `auto_decision` line carries `bb_w` and `bb_over` (compare `bb_w` with the chart: the band's width three candles before the POP candle, upper line minus lower over the middle); one over 9.6 reads "skipped: the band was …% wide before the pop (the limit is 9.6%)"; one at or under it goes on to be bought.
33. **The quote log.** With `"logQuotes": true` in `auto` and TWS connected, each yellow POP's `auto_decision` line in the log should be followed within a second or so by an `auto_quote` line for the same `alert_id` with `bid`, `ask` and `spread_pct` (compare one with TWS's own quote of the stock at that moment). A stock with no real-time data reads `bid: null, ask: null` after 3 s, or carries TWS's words in `error`. In Watch only with TWS closed there are decisions and no `auto_quote` lines. Nothing about an order changes: the same buys, at the same moments.
34. **The candle files.** With `"saveCandles": true` and TWS connected, three hours after a yellow POP (at once after a restart, for the POPs already that old) the log should show `auto_candles` for its stock with a count of some hundreds, and `logs/candles/<date>/<TICKER>.json` should hold the day and the trading day before it: compare a few candles with the chart (the pre-market ones above all, and their volume). An `error` there is TWS's own words: "no market data permissions" means the account has no data for that stock, "pacing violation" that too much was asked at once (it tries again by itself).
35. **The BK channel watches.** With `"backWatch": true` in `auto` (and `backBuy` off), the start-up line should say "the BK channel WATCHES (it places nothing): a BACK within 10 candles of a yellow POP, under the POP's price, its POP's band no wider than 9.6%". After a yellow POP in a range, its BK (the script's "bk" mark at the basis, within 10 candles) should appear in the panel's list within a few seconds as "would place BK: would buy at up to … (0.5% over the line …): … shares ($400), take-profit …, stop …; N candles after its POP at …", or as "skipped BK: …" with the rule that stopped it; the log has an `auto_back` line for each (compare `pop_price` and `since_n` with the chart) and, with the quote log on, an `auto_quote` line after it. TWS's order list must not change because of a BK: no new order, no cancelled POP buy.
36. **The BK channel buys.** With `"backBuy": true` (and `"backNeedGreenPop": true`) the start-up line should say "the BK channel BUYS when the automation is On (at the line + 0.5%, waiting 60 s, all at +7%, stop -5%) … its POP's candle green". With the automation On, a BK that passes should read "placed BK: buys at up to … (0.5% over the line …): … shares ($400), take-profit …, stop …, waits 1 min; N candles after its POP at …" (or "over the ask …, under the line …" when the ask was under it) and TWS should show a BUY LMT good till a minute later (GTD) with a take-profit for all the shares 7% over the line and a stop 5% under it. Compare the fill with the line in the text: how often the buy fills, and how far over the line, is what to learn first. A POP buy of the same stock waiting at that moment must stay as it was. A BK buy that does not fill in the minute is cancelled by IB and reads "expired unfilled". Once filled, the exit watch should log `auto_watch` / `auto_stop` lines for it as for a POP's position. Before script v54 is in the 1-minute alert every BK reads "skipped BK: the alert does not say whether its POP's candle was green".
37. **The 3-minute BK.** With script v55 in the alert moved to a 3m chart ("POP: the basis's timeframe" 3, "BACK fires at" "The touch's close above the basis") and `backAnyPop`, `backNeedClose`, `"backExit": "pop"` and `backPerTicker` in `auto`, the start-up line should say "the BK channel BUYS when the automation is On (at the close + 0.5%, waiting 60 s, the POP's exit: 25% at +10%, stop -10%): a BACK within 10 candles of a POP (gray ones too), under the POP's price, sent at its candle's close above the basis, its POP's candle green, up to 5 a stock, one after the other". A gray POP should leave an `auto_alert` line with its price and no decision; its BK, at the 3m candle's close, should read "BK: would buy at up to … (0.5% over the close …): … shares ($400), take-profit … for N of them, stop …; N candles after its POP at …" (On: "buys …, waits 1 min", and TWS a BUY LMT GTD with a take-profit for a quarter of the shares 10% over the close and a stop 10% under it). The alert's messages should say `| candle 3 | … | touched … | at close | … | tf 3`. A BK skipped "the helper did not hear the POP it follows" on a 3m alert means the alert says no `candle 3`.
38. **The POP bought over its candle's high.** With script v56 in the 3-minute alert and `"entryFrom": "high"`, `"entryOverHighPct": 1`, `"entryValidSec": 900` in `auto`, the start-up line should say "buy if >= the POP candle's high + 1% (15 min)", and a yellow POP's decision should read "would buy if ≥ … (1% over its POP candle's high …): … shares ($400), …, waiting 15 min" (On: "buys if ≥ …", and TWS a BUY STP LMT with that trigger, good till 15 minutes later). Compare the high with the POP candle on the chart. Before v56 is in the alert every POP reads "skipped: the alert does not say its POP candle's high".
39. **The day's money.** With `"cashUsd": 1500` and `"checkCash": true` in `auto` and one range of $300 buys, the start-up line should end "at most $1500 spent a day (POPs and BKs together, by the fills), the account's settled cash read from TWS before each buy", and the panel should show "Money: $0 of $1,500 spent today, $1,500 left (by the fills) · settled cash read from TWS at each buy". On, at the first buy, the log should have a `tws_cash` line with the paper account's settled cash and the panel "settled cash $… (TWS, hh:mm)"; a `tws_cash` with an `error` means TWS did not give it (each buy then reads "skipped: the account's settled cash is not known"). Each fill should raise "spent" by what it cost; once five have filled, "Money: $1,4xx of $1,500 spent", the waiting buys cancelled in TWS (an `auto_cash_full` line and `cancel` lines with "the day's money is spent") and later POPs "skipped: $1,4xx of the day's $1500 is spent: a $300 buy does not fit". A sale must not lower "spent".
40. **The spread rule, and the take-profit's size.** With `"maxSpreadPct": 5` in `auto` the start-up line should say "bid and ask no further apart than 5%" and the panel's rule line the same. A yellow POP on a stock with a wide quote should read "skipped: the spread is …% (bid …, ask …; the limit is 5%)" within a second or so of its alert, and one that is bought should carry `spread_pct` in its `auto_decision` line (compare with TWS's quote at that moment); with TWS closed (Watch only) every decision reads `spread_pct: null` and nothing is skipped for it. At the first bracket of the day the log should have three `tws_qty` lines (the buy, its take-profit, its stop): if the take-profit's reads `qty` larger than `was`, a `tp_resized` line should follow within a second and then another `tws_qty` with the part's size (TWS took it) or a `change_refused` (it did not); TWS's order list should then show the take-profit for the part (0/67, say), not the whole (0/270). After the buy fills, look again: a second `tp_resized` with `when: "filled"` means TWS had set it back.
41. **The 5-second candles.** With `"saveFineCandles": true` in `auto` the start-up line should name "5-second candles of the hour around each POP it buys or would buy". About 56 minutes after a POP that was bought (or, on Watch only, would have been) the log should show `auto_fine_candles` for it with some hundreds of candles and `logs/candles-5s/<date>/<TICKER>-<hhmmss>.json` should exist: compare a few candles around the buy with TWS's 5-second chart. A skipped POP gets no file. An `error` there is TWS's own words ("no data", a pacing violation: it tries again by itself).
42. **One sell order at a time.** When a stop of the automation triggers and does not sell everything at once (the price falls through its limit), the log should show, in this order: the stop's fills, `auto_watch` `stop_due`, a `cancel` line with `leg: "stop"` and `for: "sell"`, the stop's `order_status` `Cancelled`, and only then the `sell` through the take-profit, for what is still held. The account's position in TWS must read 0 afterwards, never a negative number, and no `oversold` line may appear. If one does, the helper's window says OVERSOLD in capitals: close the short by hand and send the log.
43. **Kept past the take-profit.** With `"runOverBand": true` in `auto` the start-up line should say "kept past the take-profit while the price runs over the 3-minute Bollinger band (stop to +10%, sold at a close under the band)" and the panel's rule line "over the band: kept, stop +10%". For each position the log should show an `auto_band` line a few seconds after every 3-minute candle: compare its `upper` with the upper line of a 3-minute chart with BB (20, 2, EMA basis) at that candle; they should agree to about a cent. **The first thing to learn:** when a trade is up 10% with its take-profit over the band, the log should show `target_moved` (to +100% of the buy's trigger) and no `change_refused` after it, and TWS's order list the take-profit at that price. If TWS refuses it, the order keeps its first take-profit and carries a note. Then, on a trade that reaches +20%: `auto_run` `kept`, a `stop_moved` to +10%, and at the first 3-minute close under the upper line `auto_watch` `band_exit` followed by the `sell`. Stop the helper with Ctrl-C while a take-profit is out of the way and the trade not kept: the window should say "its take-profit is back at …" before it exits, and TWS should show it there. And when a kept trade is sold with the bid within about 2% of its raised stop, the log should show the stop's `cancel` (`for: "sell"`) and its `Cancelled` before the `sell`, as in item 42.
44. **A quick order.** Select a ticker on the dashboard: the strip at the foot of the 📐 sidebar should read "Buy $400 @ ask +1%" (your sizes). One click: a bracket in TWS priced from the ask of that moment, the line on the strip and in the Orders tab with "no alert behind it: priced from the live ask …", Cancel while it waits, Sell once it holds. A second click on the same ticker inside 10 s is refused as a duplicate; a ticker TWS has no live ask for is refused with "no ask for … from TWS", and nothing is sent.
45. **The delta watch.** With `"deltaWatch": true` in `auto` the start-up line should end "the delta of every held position's 3-minute candles is watched and written down". After a buy fills: an `auto_delta` line `watching`, then one `candle` line about five seconds after each 3-minute candle's end, whose `delta` should have the sign and roughly the size of the VD-S bar on the chart (set to 5 seconds), and a file in `logs/delta/`. No order should change because of it; an `auto_delta_failed` line with "pacing" in it means it asks too often.
46. **The "never worked" cut.** With `"earlyCut": "watch"` in `auto` the start-up line should say "a trade never 3% up written down (watching only, nothing sold) at a 3-minute close 3% under the buy", and the dashboard's rule line should end "never +3%: cut at a close −3% (watching only)". After a buy fills: `auto_watch` `watching` carries `cut` (`mode`, and `from: "fill"` for a buy placed and filled with TWS connected throughout); about three seconds after each 3-minute candle's end an `auto_cut` line, `candle` or `worked`, and with `runOverBand` on still one history request for a candle (the `auto_band` line beside it). Do the `candle` lines' closes agree with the chart's 3-minute candles? A trade that closes a candle more than 3% under its buy without having been 3% up: one `would_sell` line and a line in the window, and **no order changed**. Compare its `bid_pct` with what the trade then made. With `"sell"` (only at your word): `auto_watch` `cut`, an `auto_sell` with `why: "cut"` at once, the take-profit order in TWS moved to just under the bid, the stop still there, then `flat`.
47. **The band on 2-minute candles.** With `"runBandMinutes": 2` in `auto` the start-up line should say "kept past the take-profit while the price runs over the 2-minute Bollinger band", and the dashboard's rule line "over the 2-min band: kept, stop +10%". After a buy fills: an `auto_band` line about three seconds after each **even** minute, with `minutes: 2`. Put a Bollinger band (20, 2, EMA basis) on a 2-minute chart of the stock: do the line's `upper` and `close` agree with it? A kept trade should be sold (`band_exit`) at the first 2-minute candle that closes under the upper line, and the window should say "the 2-minute candle closed at …". With the cut on, its `auto_cut` lines still come after each 3-minute candle's end.
48. **A buy that triggers and does not fill.** With `"entryUnfilledSec": 15` in `auto` the start-up line should say "cancelled when it has triggered and filled nothing in 15 s", and the dashboard's rule line "cancelled if unfilled 15 s after it triggers". When a buy triggers and does not fill (the order in TWS turns from waiting to working, nothing bought): about 15 seconds later a `cancel` with that `why`, an `auto_unfilled` line, and the order gone from TWS with its two exits. A buy that fills in its first seconds must not be touched. Worth a look after each morning: how many `auto_unfilled` lines, and what those stocks did next.

## Live accounts

The bridge refuses to place orders on a live account until you set `"paperOnly": false` in `config.json` by hand and restart it. There is no way to change that from the dashboard or over HTTP. For a live login also set `tws.port` to TWS's live port (`7496`).

The automation has a second lock of its own, `"auto": { "paperOnly": true }`, which is the default also when the file has no `auto` section. With `paperOnly` off and `auto.paperOnly` on, your clicks trade the live account and the automation places nothing on it.

Try it on the paper login first: one focus, one preview, one small order, one cancel.

For the automation on a small live account (a cash account: settled cash only), set `auto.cashUsd` to the money it may spend in a day and turn on `auto.checkCash` (see "The day's money"); run the same settings on the paper login first.

## The log

`logs/YYYY-MM-DD.jsonl`, one file per New York date, one JSON object per line: the requests with their results, every order with the alert's price, the computed prices and the order ids, every status change, every fill with `slip_pct` (the average fill against the alert's price), every message from TWS about an order. The token is never written.

A chase and a sell are logged like an order, before anything is sent (one that cannot be written down is not sent):

- `quote_read`: one read of TWS's ask or bid for a click: `ticker`, `side`, the `price` used, TWS's `first` answer, `ticks` heard and `ms` it took.
- `chase`: `order_id`, the `ask` it read, `alert_price`, `chase_pct`, `chases` (the count after it), `legs` (which orders were changed), `from` (the prices before) and `prices` (the prices after).
- `sell`: `order_id`, the `bid` it read, `position` (the account's, from TWS), `held` (by the book), `via`, `qty`, `limit`, `reprice` (a move of a sell already working) and `exit` (the block `/orders` shows).
- `change_refused`: TWS refused a change; `leg`, `code`, `message`, and `prices` (what the book went back to).
- `order_open`: TWS reported an order with a price or quantity other than the book's (a change made by hand in TWS); `leg` and the new `prices`.
- `chase_failed` / `sell_failed`: a message could not be sent; `sell_cleanup`: a refused sell order was cancelled by its id; `cancel` with `for: "sell"`: a cancel a sell had to send first.
- `exit_cleanup`: a sell order left working on an order that holds nothing was cancelled by the bridge; `leg`, `leg_order_id`, `why` and the `note` put on the order.
- `order_placed` of a stop entry also has `good_till_date`: the time exactly as it went to TWS.
- `entry_expired`: a stop entry ended `Cancelled` with nothing filled at its time, and the bridge had not asked to cancel it; `good_until` and the `note` put on the order.

The sell order's own status changes and fills are `order_status` and `fill` lines with `leg: "exit"`.

The automation's lines:

- `auto_mode`: the switch was changed; `mode` and `was`. `auto_feed`: the dashboard told the bridge where the alerts are; `server` (never the token).
- `auto_alert`: a gray POP was seen and left alone by the POP channel; `alert_id`, `ticker`, `alert_at`, `weak` and (since 2026-12-02) `price`, which the BK channel remembers it by with `auto.backAnyPop`.
- `auto_decision`: one per yellow POP while the automation is not off (since script v54 also `body_pct`, the POP candle's close against its open in %; since v56 `pop_high`, the POP candle's high, which `auto.entryFrom` "high" prices the buy from, `no_high` when it is missing): `alert_id`, `alert_at`, `ticker`, `price`, `vol_x`, `rvol1` and `rvol5` (the stock's RVol 1m / 5m as the script read it, when the alert carries them), `ran_pct` (how far the run's high was above its basis), `on_list` (whether the stock was on the dashboard's Momentum list at the alert) and `list_rvol1` (that list's own RVol 1m of the stock, null off the list; another scale than `rvol1`), `bb_w` and `bb_over` (since script v51: how wide the Bollinger band was three candles before the POP candle, in % of its middle line, and where the POP candle closed against the band's upper line, in %; absent from an older script's alert), `mode`, `action` (`placed`, `would_place`, `skipped`, `failed`), `reason` (a code), `text` (the same in words), `order_id` and `plan` (trigger, limit, quantity, exits, `good_until`).
- `auto_quote` (with `auto.logQuotes`): the stock's quote a moment after its POP (or BK) was decided: `alert_id`, `ticker`, `alert_at`, `price` (the alert's), `bid`, `ask`, `last` (the latest TWS sent within the read; null for what it did not send within 3 s), `spread_pct` (ask less bid, in percent of their middle; null when a side is missing), `first_bid` / `first_ask` (only when they differ from `bid` / `ask`: what TWS sent first, which on a stock read minutes before is the bid and ask it kept from that read; since 2026-12-01 evening the read listens 1.5 s before it takes the latest, after every BK of that day had logged its POP's old quote), `waited_ms`, and `error` with TWS's words when it ended the stream or does not know the stock. No line when TWS was not connected. It is how wide the market stood when a buy would have gone out: a POP on a stock 5% apart costs that much to get into, whatever its chart says.
- `auto_candles` (with `auto.saveCandles`): a stock's candles were saved, or could not be: `day`, `ticker`, `from` / `to` (the first candle TWS gave, a trading day back, and the window's end: three hours after the stock's last POP, 20:00 New York at the latest), `candles` (how many) and `file`, or `error` with `attempt` and `gave_up` (a request is tried three times, five minutes apart). The file is JSON: `ticker`, `day`, `from`, `to`, `span` ("2 trading days"; a file without it is of the first build, 2026-11-30, which began at 04:00 of the day, and is fetched again), `saved_at`, `source`, `columns` (`t o h l c v n`: the candle's start in epoch seconds, open, high, low, close, shares, trades) and `candles`, one row a minute that traded. Two requests a minute at most, so a busy morning's files arrive over some minutes.
- `auto_fine_candles` (with `auto.saveFineCandles`): one POP's hour of 5-second candles was saved: `day`, `ticker`, `alert_at`, `from` (the first candle kept), `to` (the window's end, 55 minutes after the alert), `candles` (how many) and `file` (under `logs/candles-5s/`); or `candles: null` with TWS's `error`, the `attempt` and `gave_up` after the third.
- `exits_held`: IB answered an exit of a bracket with "Order held while securities are located" (code 404): `order_id`, `ticker`, `leg`, `source`, `repair` (whether the bridge will send the exits anew: a clicked order), `warning` (the text on the order) and `after_restart` (the text a restart puts there instead: it resumes nothing). `again: true` when it is the bridge's own exits that are held. `exits_repaired`: the bracket's two exits are out and the bridge is about to place its own (written before they are sent): `qty`, `held`, `position`, `oca` (the group's name), `were` (what the old exits had come to), `stop` (`leg_order_id`, `replaces`, `stop`, `stop_limit`), `take_profit` (`leg_order_id`, `replaces`, `price`) and `after_restart`. `exits_working`: TWS reported the new stop working (`qty`, the `note` on the order, `error` when the take-profit was not taken). `exits_repair_failed`: the order has no stop that is known to work and the bridge does no more (`message`, `warning`). `exits_settled`: the order holds nothing any more and its warning came off. `order_held`: TWS's own 404 line about an exit (`leg`, `leg_order_id`, `message`), kept for the record: the order's error is the warning, not this line.
- `auto_recorded` (with `auto.popCandleMinutes`): a POP of another candle than the automation trades, written down and not decided on: `alert_id`, `ticker`, `alert_at`, `candle_tf`, `weak`, `price` and the alert's readings as a decision carries them (`vol_x`, `rvol1`, `rvol5`, `ran_pct`, `on_list`, `list_rvol1`, `bb_w`, `bb_over`, `body_pct`, `pop_high`). No order comes of it.
- `auto_delta_entry` (with `auto.deltaEntryWatch`): one step of the delta entry watch on a POP it does not trade: `alert_id`, `ticker`, `alert_at`, `candle_end` (the POP candle's end), `action`, `reason`, `text`, and what was read. `action` `would_buy` with `reason` `at_once` (the POP candle at the cut or more: `share`, `trigger`, `trigger_gap_pct`, `spread_pct`) or `at_close` (the breakout candle after a thin POP: `share`, `buy_price` = its close, `limit`, `ask`, `ask_within_limit`, `minutes_after`, `candles_read`); `following` (a thin POP: `share`, `level` = the POP candle's high, `until`); `candle` (a minute read while following that was not the candle: `not_green`, `under_level`, `under_cut`, `wide_spread`, `no_seconds`, or the read failed); `no_breakout` (the wait ended; with `reason` `unread` some candle over the level could not be read, `candles_unread`, so it is not a clean "no"); `skipped` (not judged, or no buy by the plan's own rules: `under_min_price`, `small_pop`, `low_rvol`, `no_high`, `outside_hours`, `late`, `other_candle`, `no_seconds`, `wide_trigger_gap`, `wide_spread`, `ticker_done`, `ticker_followed`, `too_many`); `error` (`tws_down`, `tws_error`, `busy`, `no_stream`, `file`). `share` is the candle's net in percent of its volume, `share_without_big` the same without its biggest second where that second holds over half of the volume, `cross` whether `share` leaves it out, `no_before` that the read held nothing before the candle's first traded second (it was set against its own open). No order comes of any of them.
- `auto_back` (with `auto.backWatch`): one per BACK alert the BK channel judged (none for the BACK of a gray POP): the fields of an `auto_decision` line (`price` is the BACK's own; `vol_x`, `rvol1`, `rvol5`, `ran_pct`, `bb_w`, `bb_over` and `body_pct` are its POP's readings as the BACK's message repeats them), with `stage: "back"`, `since_n` (candles after its POP), `touched` (the level it touched, when the script fires at the touch), `at_close` (true for a BACK sent at its candle's close above the basis, script v55), `pop_price` and `pop_at` (the POP the bridge measured it against, yellow, or gray with `auto.backAnyPop`; null when it heard none). `action` is `placed`, `would_place`, `skipped` or `failed`; `reason` is one of `outside_hours`, `late`, `no_time`, `no_price`, `under_min_price`, `no_since`, `not_at_close`, `far`, `no_pop`, `above_pop`, `wide_band`, `not_green`, `ticker_done`, `ticker_busy`, `day_full`, `window_closing`, `chase`, a blocker's code (`halted`, `tws_down`, …) or a refusal's (`too_expensive`, `too_many_shares`, `duplicate`, …); `text` starts with "BK: "; `order_id` is the buy's when placed; `plan` holds `trigger` (the price the buy was worked out from: the line, or the ask or the alert's price under it), `limit`, `qty`, `take_profit`, `stop` and `good_until`. A placed BK's order is an `order_placed` line like a POP's, with `asked.stage: "back"`, `entry: "now"` and a `good_till_date`.
- `order_placed` of an automation order has `source: "auto"` (a click's has `"click"`).
- `auto_watch`: the exit watch on one order: `what` is `watching` (it holds shares; a quote stream was asked for), `tp_crossed` or `stop_due` (with the `level`, the `last` price and the `bid`), `cleared` (the wait ended and nothing was sent: the bid was back above the stop, or back under cost for a take-profit, or the exit was gone), `flat` (it holds nothing any more, after one of those), `no_quotes` / `quotes_silent` (no live prices for it from TWS), `gave_up` (a sell that cannot go through: the account does not hold the shares).
- `auto_stop`: the watch moved the stop of a position: `why` (`to_entry`, `fit` = made to fit what is held after the take-profit sold, `trail`, `run` = a trade kept past its take-profit, its stop to `auto.runStopPct`), `stop`, `stop_limit`, `qty`, `via` (`moved` = the stop order changed, `placed` = it was gone and a new one was placed), `cost`, `hi` (the highest trade seen: what sends the stop to the entry) and `hi_bid` (the highest bid seen: what it trails). With it comes the bridge's own line, `stop_moved` (`from` and the new `prices`) or `stop_placed` (`replaces`). `auto_stop_failed`: a move that did not go out, with its `code`, once per code; `stop_move_failed`: a message that could not be sent; `stop_cleanup`: a stop of the watch's own that TWS answered with an error was cancelled by its id (no second one is placed until TWS has answered that).
- `auto_watch` with `what: "stop_by_hand"`: the stop was cancelled by hand; the watch leaves the stop of that order alone from there. `what: "stop_gave_up"`: five stop moves in a row were refused; the watch tries no more stop orders for it, and the order's `note` says to look at it in TWS (if no stop is working, the bridge still watches the place it should have and sells at the bid when the bid gets there).
- `auto_watch` with `what: "target_sold"`: a take-profit that had been passed over has sold its part; what is left is the trailing stop's.
- `auto_band` (with `auto.runOverBand`): the band read after one of its candles' end for one position: `minutes` (the candles' length), `candles` (how many TWS gave), `candle` (the last finished one's start), `high`, `close`, `basis`, `upper`, `target`, `over` (the target over the upper line; null with no band), `kept`, and `again` on a kept trade's second read after the same candle. `auto_band_failed`: TWS gave no candles (`code`, `message`; the same answer repeating is one line).
- `auto_delta` (with `auto.deltaWatch`): the delta watch on one order that holds shares. `what` is `watching` (`since`: the fill), `candle` (one finished 3-minute candle: `candle`, `open` / `high` / `low` / `close`, `volume`, `delta`, `times`, `green`, `big`, `signs`, `fill`, `gain_pct`, `best_pct`, `in_profit`, `up10`, `partial` when the buy is older than TWS's hour), `would_sell` (`rule`, `candle`, `price`, `gain_pct`: a sign the research sold on; nothing is sold), `bright` (the first moment after the buy at which the forming candle's delta was red and twice the usual size: `at`, `secs` since the buy, `price`, `gain_pct`, `running`, `usual`, and `at_fill`, the buy's candle as the buy filled) or `ended` (`candles`, `would`, `at_fill`, `bright`). `auto_delta_failed`: a read of the 5-second candles failed (`error`); it is asked again half a minute later.
- `auto_run`: what the rule did with one order: `what` is `open` (the take-profit moved out of the way: `take_profit`, `target`, `upper`, `bid`), `back` (put back, with the `why`: the band, the gain, the stop, no live bid, a missed trade at its price, a take-profit that had begun to sell, or `stopping`), `kept` (`last`, `bid`, `target`, `stop`), `print_ignored`, `not_kept`, `by_hand` or `gave_up`. `auto_run_failed`: a take-profit move that did not go through. `target_moved` / `target_move_failed` are the order change itself (`from`, `prices`), as `stop_moved` is for a stop.
- `auto_watch` with `what: "band_exit"`: a kept trade's candle closed under its band (`candle`, `close`, `upper`, `basis`, `bid`, `held`); the `auto_sell` lines after it carry `why: "band_exit"`.
- `auto_unfilled` (with `auto.entryUnfilledSec`): a buy of the automation cancelled because it had triggered and filled nothing in that many seconds: `trigger`, `limit`, `secs`. The `cancel` line before it carries the `why`.
- `auto_cut` (with `auto.earlyCut`): the "never worked" cut on one position. `what` is `candle` (one finished 3-minute candle judged: `candle`, `close`, `close_pct`, `best`, `best_pct`, `cost`, `under`, `up`, `candles`, `sign`), `worked` (the trade has been `up` over its cost: `best`, `best_pct`, `best_candle`; the rule is over for it), `would_sell` (with `"watch"`: the sign, once; `close_pct`, `best_pct`, `last`, `bid`, `bid_pct`, `held`), or `left` (the sign on a trade whose stop or take-profit is not as it was placed: the `why`). `auto_cut_failed`: the candles could not be read (`code`, `message`); asked again 10 s later.
- `auto_watch` with `what: "cut"` (with `"earlyCut": "sell"`): the sign acted on (`candle`, `close`, `close_pct`, `best_pct`, `cost`, `under`, `bid`, `held`); the `auto_sell` lines after it carry `why: "cut"`. The `watching` line of a position the rule is for carries `cut` (`mode`, `under_pct`, `up_pct`, `from`: `fill` or `placed`).
- `cancel` with `why`: a waiting buy of the automation cancelled at a halt, when it was switched off or to watch only, or when its range had its trades.
- `auto_range_full`: a range's last trade filled while buys of that range were still waiting: `start` / `end` (the range, as set), `trades` (filled in it by then), `max_trades` and `cancelled` (the ids of the buys a cancel went out for; empty while TWS is not connected), and `channel: "back"` when it is the BK channel's range (each channel fills its own range and cancels only its own waiting buys). Written once per batch of cancels; a buy that fills before its cancel arrives counts as a trade and is watched like any other.
- `auto_cash_full`: a fill left the day's money (`auto.cashUsd`) too small for another buy while buys were still waiting: `cash_usd`, `spent_usd` (today's fills at cost), `held_usd` (positions from an earlier day) and `cancelled` (the ids of the buys a cancel went out for, both channels').
- `tws_qty`: TWS's own size of one order (`leg`: `parent`, `take_profit`, `stop`, `exit`), at its first report and whenever it changes: `qty` is TWS's, `was` what the bridge took it to be (null when it had no word of it).
- `oversold`: an order's sells (its take-profit, its stop, its sell orders) have filled for more than it bought: `bought`, `sold`, `short` (= sold − bought), once for each amount. The account may be short by that much: look at TWS. See "Sold more than bought".
- `cancel` with `for: "sell"` and `leg: "stop"`: the stop was taken out so that a sell could go alone ("One sell order at a time").
- `tp_resized`: a take-profit of the automation that TWS reported larger than its part was sent again with its own size: `from` (TWS's), `to` (the part), `when` (`waiting` = the buy had not filled, `filled`). `tp_resize_failed`: the message could not be sent.
- `tws_cash`: the account's settled cash read for a buy (`auto.checkCash`): `usd` (null when TWS did not say) and `error` (why). Never the account's number.
- `entry_expiry_assumed`: a stop entry (clicked or automatic) with nothing filled whose time had passed before the bridge connected: TWS reports nothing for an order that ended while the bridge was away, so the bridge takes it as expired, a few seconds after connecting. `entry_expired` follows.
- `auto_sell`: a sell the watch sent: `why`, `qty`, `limit`, `via`, `bid`, `bid_from` (`stream` or `tws`) and `sells` (the count). The usual `sell` line is written with it. `auto_sell_failed`: one that did not go out, with the `code`; the same refusal repeating is written once.

Not every request is a line. The dashboard's polls (`GET /status`, `GET /orders`, `GET /auto`) are left out when they are answered; one that fails is logged. Refused calls (wrong token, wrong origin) are logged up to 30 a minute and counted beyond that.

To check a focus against what TWS did with it:

- `focus`: `ticker`, `conid`, `group`, `sent` (the exact string that went to TWS, `"<conid>@SMART"`) and `request_id` (the group's subscription it went under).
- `display_group_shows`: one line every time TWS says what a group shows: `group`, `contract_info` (exactly as TWS sent it), `ticker` (when known), `request_id`, and `cause`: `focus` (it names the contract a focus sent to that group within the last 2 s), `initial` (the group's first word on a connection) or `tws` (changed in TWS). Nothing is thinned out; only an event that repeats the one before it word for word, with no focus in between, is left out.
- `display_group_ticker`: the name of a contract id, when TWS gives it.

A `focus` line with no `display_group_shows` line after it means TWS took the request and reported no change. A `display_group_shows` line with `cause: "focus"` while no window moved means TWS changed that group and the windows are linked to another one. For the configured group the console says the same as it happens:

```
group 4 now shows RAYA (755531415@SMART) ← focus
group 4 now shows WHLR (700@SMART) ← changed in TWS
```

The files are not cleaned up; delete old ones when you like. Today's file is what the day's orders are read back from at a start: the daily count, the duplicate window and the one-order-per-alert rule all survive a restart through it, and so do the chases (their count and the prices they left), a sell and what it has sold, what each order still holds, a stop entry's trigger and time, an expiry the bridge saw, and a cancel it asked for (so that TWS's confirmation after a restart is not taken for an expiry). A file written by an older bridge reads back too (its orders as buys now).

## HTTP API

JSON in and out. Every request except `OPTIONS` needs the `X-Bridge-Token` header; a `POST` body is `Content-Type: application/json`, at most 4 KB, and holds only the fields listed (an unknown field is a 400; `null` for an optional field means "not given").

- Success: `{ "data": … }`
- Failure: `{ "error": "the sentence to show", "code": "a_stable_name" }` with a 4xx / 5xx status. `error` is for the operator; `code` is for the page (the table below).

| Call | Body | `data` |
|---|---|---|
| `GET /status` | – | `{ version, tws: { connected, port, paper, accounts, offline }, enabled, halted, paper_only, display_group, display_groups: [{ id, shows }], order, limits, today: { orders, filled } }` (`order` has every setting of the table above, `order.maxChases`, `order.sellOffsetPct`, `order.amountUsd`, `order.askFallback`, `order.entryStopPct`, `order.entryStopLimitPct` and `order.entryValidSec` among them) |
| `POST /focus` | `{ ticker }` | `{ ticker, conid, group }` |
| `POST /preview` | the same body as `/order` | `{ ticker, entry, qty, sizing, limit, trigger, good_until, take_profit, stop, stop_limit, notional, price_from, note, checks }` |
| `POST /order` | `{ ticker, alert_price, alert_stop?, qty?, stage?, alert_at?, alert_id?, entry? }`, or for a quick order `{ ticker, quick: true, qty?, stage?, entry? }` | `{ order_id, ticker, entry, qty, sizing, limit, trigger, good_until, take_profit, stop, stop_limit, price_from, note, status }` |
| `GET /orders` | – | today's orders (New York date), newest first |
| `POST /cancel` | `{ order_id }` | `{ order_id, status }` |
| `POST /chase` | `{ order_id }` | `{ order_id, limit, take_profit, stop, stop_limit, chases, status }` |
| `POST /sell` | `{ order_id }` | `{ order_id, qty, limit, status, via }` |
| `POST /halt` | `{ halted }` | `{ halted }` |
| `GET /auto` | – | the automation: `{ mode, blocked, blocked_text, window, rule, feed, today, decisions }` |
| `POST /auto` | `{ mode }` | the same, after the switch |
| `POST /auto/feed` | `{ server, token }` | `{ paired: true, server }` |

Notes on the calls:

- **`/auto`**: `mode` is `"off"`, `"watch"` or `"on"`. `blocked` says why it would place nothing right now (`off`, `watch`, `disabled`, `halted`, `tws_down`, `tws_offline`, `not_paper`, `no_feed`, `outside_hours`, `day_full`, `no_slot`, `no_cash`), `null` when the next yellow POP is bought; `blocked_text` is the same in words. `windows` are the day's ranges in the order of `config.json`, each with `start` / `end` as set (New York), `start_at` / `end_at` as today's instants, `open`, `amount_usd`, `budget_usd`, `max_trades` (`budget_usd ÷ amount_usd`) and today's `placed`, `trades` (filled) and `waiting` in it. `window` is one of them without the amounts and counts: the open range, else the next one of today, else the last (kept for a page from before the ranges). `rule` is the `auto` settings in use (among them `max_waiting`, `min_price`, `min_ran_pct`, `min_rvol1`, `max_band_width_pct`, `need_close_over_band`, `max_spread_pct`, `take_profit_portion`, `stop_to_entry_at_pct` and `trail_pct`); its `amount_usd`, `budget_usd`, `max_trades` and `slots` (the same number as `max_trades`) are those of the range `window` names. `feed` is the alert stream: `paired` (the bridge has been told where it is), `server`, `state` (`off`, `connecting`, `connected`, `retrying`, `unauthorized`), `connected_at`, `last_event_at`, `error`. `today` counts the yellow and gray POPs seen and, over all ranges, the buys `placed`, the `trades` (filled), those `waiting` and `held`; `slots_free` is the waiting places left (`max_waiting` less `waiting`) while a range is open that has not had its trades, else 0 (it does not look at the day's order limit: `blocked` does). `decisions` are today's, newest first, at most 100, each as its `auto_decision` log line; the BK channel's are among them, each as its `auto_back` line (`stage: "back"`). `back` is the BK channel: `watch` (whether it is on), `buy` (`auto.backBuy`), `max_candles`, `max_band_width_pct`, `need_green_pop`, `any_pop`, `need_close`, `exit` (`"back"` or `"pop"`), `per_ticker`, `limit_pct`, `take_profit_pct`, `stop_pct`, `valid_sec`, `max_chase_pct`, `would_place` (how many BKs it would have bought today), and its own orders: `placed` and `trades` (filled) today, `waiting` now, `held` (positions, any day). `today`'s counts and `windows` are the POP channel's alone. `money` is the day's money (`auto.cashUsd`, `auto.checkCash`): `cash_usd` (0 = no limit), `spent_usd` (today's buys that filled, both channels, at cost), `held_usd` (positions from an earlier day, at cost), `free_usd` (what is left; null with no limit), `check_cash` and `settled_cash` (the last reading from TWS: `usd`, `error`, `at`; null before one). `POST /auto` takes `{ mode }` and nothing else; it takes effect at once and is saved to `state.json` (500 `not_saved` if that fails, with the mode changed all the same).
- **`/auto/feed`** is the dashboard telling the bridge where the alerts are: `server` must be one of `allowedOrigins`, `token` is the one the server gave for its alert stream. It is kept in `state.json` and never logged.

- **`/status`**: `tws.connected` means the socket to TWS is up and TWS has finished its handshake. `tws.accounts` are masked (`DU…67`); `tws.paper` is true when every one of them starts with `D`. `tws.offline` is true while TWS is connected to the bridge but says it has lost IB's servers: orders are refused (`tws_offline`) until it is back, because TWS would hold them and send them later. `display_group` is the configured group; `display_groups` is what each of TWS's groups shows now, by group number: `shows` is a ticker, the raw `"<conid>@<exchange>"` while the ticker is not known, `"combo"`, or `null` for nothing (the list is empty while TWS is not connected or has not listed its groups). `order` and `limits` are the settings from `config.json`. `today.filled` counts the orders with any fill.
- **`/focus`** works when orders are disabled, halted or the account is live: it places nothing.
- **`/order`**: `ticker` is upper-cased and must look like a US symbol. `alert_price` and `alert_stop` are JSON numbers above 0 and under 100000. `qty` is a whole number (default `order.qty`). `alert_at` is ISO text or epoch milliseconds / seconds; an alert older than 10 minutes is refused. `alert_id` is a string or a number and is kept as a string; `stage` is free text up to 40 characters. Both are stored with the order. `entry` is `"now"` (the default: a limit buy) or `"stop"` (a stop entry, see "Stop entry"); anything else is a 400.
  `entry` in the answer says which it is. For a stop entry `limit` is its limit, `trigger` its trigger and `good_until` (ISO time) when IB cancels it if nothing has filled; for a buy now `trigger` and `good_until` are `null`.
  The answer waits up to 1 s for TWS's first word: `status` is TWS's own (`PreSubmitted`, `Submitted`, …) or `PendingSubmit` when none came in time. If TWS refuses within that second the answer is 502 `tws_refused` with TWS's text.
  `sizing` says how `qty` was arrived at (`{ mode: "usd", amount_usd }` or `{ mode: "shares" }`). `price_from` is what the limit was worked out from: with `priceFrom: "ask"` it is `"ask"`, or `"alert"` when there was no live ask and `askFallback` is `"alert"`; `note` then says why ("no live ask from TWS in 800 ms: priced from the alert") and is `null` otherwise.
- **`/preview`** runs every check `/order` would, with the same body, and sends nothing: the order that would go out, or the error `/order` would give. `checks` is a list of `{ name, detail }`, one per check passed (`switches`, `account`, `alert`, `alert_age`, `shares`, `daily`, `duplicate`, `contract`, `limit`, `take_profit`, `stop`, `notional`; `alert` and `alert_age` only when the body carries `alert_id` / `alert_at`). A stop entry adds `entry` after `switches` and `trigger` before `limit`, and its `limit` check says that `maxChasePct` does not apply. `take_profit`, `stop` and `stop_limit` are `null` when that leg is switched off. `good_until` of a preview is the time a stop entry placed at that moment would have.
- **`/orders`**: each item is `{ order_id, ticker, conid, placed_at, source, asked, sizing, entry, sent, chases, status, filled_qty, avg_fill_price, slip_pct, held_qty, legs, exit, loose_exit, watch, error, note }`. `source` is `"click"` or `"auto"` (placed by the automation). `watch` is `null`, or for an order whose exit watch has begun to act (automation orders, or clicked orders when `order.watchStop` is on) `{ state, since, sells, last_error }`: `state` is `"tp_crossed"`, `"stop_due"`, `"band_exit"`, or `"cut"`, `sells` how many sells it has sent, `last_error` why the last one did not go out (see "Automation" and "Stop guard for clicked orders"). `asked` is what the page sent (`alert_price`, `alert_stop`, `qty`, `stage`, `alert_at`, `alert_id`); `entry` is `"now"` or `"stop"`; `sent` is what went to TWS (`qty`, `limit`, `trigger`, `good_until`, `take_profit`, `take_profit_qty` (the shares the take-profit is for: all, or for the automation its part), `stop`, `stop_limit`, `stop_own` (true once the automation's watch has placed a stop order of its own in the bracket's stop's place), the four `first_…` prices the bracket was placed with, `price_from`, `stop_from`, `outside_rth`, `order_ids`), its prices being the current ones (`trigger` and `good_until` are a stop entry's, `null` for a buy now; a trigger moved in TWS is followed). A stop entry that IB cancelled at its time with nothing filled has `note` "expired unfilled at HH:MM:SS New York". `chases` counts the chases. `status`, `filled_qty` and `avg_fill_price` are the buy's; `legs.take_profit` and `legs.stop` carry the exits' own. `held_qty` is what the order bought and has not sold; `exit` is the last sell (see "Sell"), `null` until Sell is clicked. `loose_exit` is `true` while the order holds nothing and a sell order of its own is still working in TWS after the bridge asked to cancel it (see "What the bridge does on its own"): worth a plain warning on the page. `error` is the last message from TWS that stopped the order or a leg, or refused a change to one; `note` the last warning or notice (at first, why the price came from the alert when the ask was asked for; later, a sell order the bridge cancelled on its own). A buy that never reached TWS, or that TWS says it does not have, reads `Inactive`.
- **`/cancel`** takes the `order_id` of a buy from `/orders` that has not filled; TWS cancels its exits with it. A filled buy is refused (`already_filled`): its take-profit and stop stay in TWS. A halt does not block it.
- **`/chase`** and **`/sell`** take the `order_id` of a buy placed today and nothing else: no price and no quantity can be sent in. Both wait up to 1 s for TWS's answer to what they sent, so `status` is TWS's own and a refusal within that second is the answer (502 `tws_refused`). See "Chase" and "Sell". A stop entry that still works is not chased (409 `not_chaseable`).
- **`/halt`** is the off switch, saved to `config.json`. `paperOnly` and `enabled` cannot be changed over HTTP.

One order per alert: when `/order` (or `/preview`) carries an `alert_id` that an order placed today already carries, it is refused with `duplicate_alert` and the text "this alert already has an order (order 123, RAYA, 04:27:31 New York)". This holds across tabs, reloads and a restart of the bridge. An alert is used up only while its order is still working, or once anything of it has filled. An order that has ended with nothing filled frees its alert, whoever ended it: you cancelled it (from the dashboard or in TWS), TWS refused it, or it could not be sent. "Ended" means TWS has confirmed it (`Cancelled`, `Inactive`); while a cancel is only asked for (`PendingCancel`) the buy can still fill and the alert stays taken. A cancelled order that had a partial fill keeps its alert. A cancelled order still counts toward `maxOrdersPerDay`. The same ticker inside `duplicateWindowSec` is refused separately (`duplicate`), with or without an `alert_id`; since 2026-12-11 a click after an order TWS has reported cancelled with nothing filled is not held by that window.

| Status | `code` |
|---|---|
| 400 | `bad_request` (a field is missing, wrong or unknown; the body is not a JSON object) |
| 401 | `bad_token` |
| 403 | `origin_not_allowed`, `bad_host` (the call was not addressed to `127.0.0.1` / `localhost`) |
| 404 | `not_found` (no such path), `unknown_ticker`, `unknown_order` |
| 405 | `method_not_allowed` |
| 409 | `disabled`, `halted`, `paper_only`, `not_paper` (the automation's own lock: seen in its decisions, not on a click), `duplicate_alert`, `daily_limit`, `duplicate`, `ambiguous_ticker`, `already_filled`, `already_done`, `no_change` (a chase that would not move the buy up; a sell already at or under the new limit), `chase_limit` (`maxChases` reached, or `0`), `too_soon` (within 300 ms of the last change to that order), `nothing_to_sell` (nothing bought, nothing left, or no position in the account), `busy` (the order kept changing under a sell: click again), `stop_entry_off` ("stop entries are switched off: order.entryStopPct is 0 in config.json"), `not_chaseable` (a stop entry that still works: "this buy waits for 0.3673: cancel it and buy now instead"; once part-filled, "order N is a stop entry (trigger 0.3673) and has part-filled: it cannot be chased") |
| 413 | `body_too_large` (over 4 KB) |
| 415 | `not_json` |
| 422 | `stale_alert` (older than 10 min), `too_many_shares`, `too_large`, `too_expensive` (one share costs more than `amountUsd`), `chase` (an order or a chase too far above the alert), `bad_prices` (among them a stop entry whose trigger rounds onto the alert's price, or whose take-profit is not above its limit) |
| 500 | `not_saved` (halt applied but not written to `config.json`; the automation's switch or alert stream applied but not written to `state.json`), `log_failed` (nothing was sent), `internal` |
| 502 | `tws_refused` (TWS said no to the order, the chase or the sell), `send_failed`, `tws_error`, `no_ask` / `no_bid` (TWS answered the quote request with an error), `no_position` (TWS's position line could not be read) |
| 503 | `tws_down` (TWS not connected), `tws_offline` (TWS has lost IB's servers) |
| 504 | `tws_timeout`, `no_ask` / `no_bid` (no live quote in time), `no_position` (no position report in time), `cancel_pending` (a sell is waiting for TWS to confirm a cancel: click again) |

If TWS refuses one leg of a bracket before the buy has filled, the bridge cancels that bracket, so a buy is never left working without the exits you clicked for. The same happens when a leg cannot be sent. A sell order of the bridge's own that TWS refuses is cancelled by its id, once, so the book ends with TWS's word on it. A sell order left working on an order that holds nothing is cancelled after 1 s. Those are the only things it sends on its own ("What the bridge does on its own" has them in full); the cancels a sell sends first (the unfilled rest of a buy, a stop left alone) are part of that click.

## Tests

```bash
npm test          # a fake TWS; no real TWS, no network
npm run typecheck
```
