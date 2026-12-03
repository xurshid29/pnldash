# tws-bridge

A small program that runs on this Mac, next to TWS. It lets the dashboard in the browser do four things in the TWS you are already logged in to:

1. **Focus**: make the TWS windows linked to one display group jump to an alert's ticker.
2. **Order**: place your usual bracket (limit buy + take-profit + stop-limit) with one click; or, as a **stop entry**, the same bracket with a buy that waits above the alert's price and fills only if the price gets there (see "Stop entry").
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
| `limits.maxShares` | `500` | Most shares in one order. |
| `limits.maxNotionalUsd` | `1000` | Most dollars in one order (shares × limit). |
| `limits.maxOrdersPerDay` | `20` | Orders per New York date. Counted from the log, so a restart does not reset it. |
| `limits.duplicateWindowSec` | `10` | The same ticker again within this many seconds is refused as a duplicate. |
| `auto` | | *Optional*, the whole section and every key in it: the automation's settings (see "Automation"). A file without it runs on the defaults below. Whether the automation is on is not here: that is the dashboard's switch, kept in `state.json`. |
| `auto.windows` | one: `04:00`–`05:00`, `400`, `2000` | The ranges of the day it buys in, 1 to 8 of them: a list of `{ "start", "end", "amountUsd", "budgetUsd" }`, all four in each. `start` / `end`: New York time, `"HH:MM"`, alerts from the first up to (not including) the second; no buy waits past `end`. `amountUsd`: dollars a buy. `budgetUsd`: the dollars of buys that may fill in the range in a day (`budgetUsd ÷ amountUsd` trades). Ranges may touch, not overlap. |
| `auto.maxWaiting` | `5` | The most buys waiting at once (placed, nothing filled yet), whatever has filled. 1 to 50. |
| `auto.maxOrdersPerDay` | `60` | The most buys placed in one New York day, filled or not, over all ranges. 1 to 500. |

(`auto.windowStart`, `auto.windowEnd`, `auto.amountUsd`, `auto.budgetUsd` and `auto.maxTrades` existed for a few hours on 2026-11-28 and are gone: they are a range's settings now. A file that still has one is refused at the start, and says which.)

| Setting | Default | Meaning |
|---|---|---|
| `auto.entryStopPct`, `auto.entryStopLimitPct`, `auto.entryValidSec` | `5.0`, `1.0`, `300` | The waiting buy: its trigger above the alert's price, its limit above the trigger, and how long it waits. |
| `auto.entryFrom`, `auto.entryOverHighPct` | `"close"`, `1` | Where the waiting buy's trigger is measured from: `"close"` = `entryStopPct` over the alert's price (the POP candle's close); `"high"` = `entryOverHighPct` over the POP candle's high (script v56's `high`, the feed's `pop_high`; an alert without it is skipped, `no_high`). The limit, the wait and the exits are as for `"close"`; the exits are measured from the trigger either way. 2026-12-03, at the operator's "buying above the POP candle high seems like a good opportunity to catch the stock who has an intention to move higher" and "let's build it" (`apps/api/scripts/research/ema-vwap/pop_break_study.py`: on 3-minute candles, 1% over the high waiting 15 minutes was ahead of 7% over the close on every day measured). |
| `auto.takeProfitPct`, `auto.stopPct`, `auto.stopLimitOffsetPct` | `20.0`, `10.0`, `3.0` | Its exits, measured from the trigger; the stop's own limit under the stop. Both exits are always sent. |
| `auto.takeProfitPortion` | `0.5` | The part of the shares the take-profit order is for (rounded down, at least one share). `1` = all of them. 0.1 to 1. |
| `auto.stopToEntryAtPct` | `10.0` | Once the bid has been this many percent above what the shares cost, the stop is moved up to that cost. `0` = not before the take-profit has sold (after it, the stop of the rest is at the cost in any case). |
| `auto.trailPct` | `20.0` | After the take-profit has sold its part, the stop of the rest follows the highest bid this many percent under it. `0` = no trailing; otherwise 5 to 90. |
| `auto.trailSteps` | `[]` | A stepped trail in place of `auto.trailPct`: a list of up to 5 steps `{ "fromPct", "trailPct" }`, their `fromPct` rising. Once the take-profit's part has sold, the stop of the rest trails the highest bid by the `trailPct` of the highest step whose `fromPct` the trade's best gain (the highest bid over the cost) has reached, and never moves down, so a wider step only waits for the price to lift it. The operator's (2026-12-02, research 4x: the one schedule ahead of the flat 20% on every set): `[{ "fromPct": 10, "trailPct": 15 }, { "fromPct": 30, "trailPct": 20 }]`. Empty: `auto.trailPct` alone. |
| `auto.maxAlertAgeSec` | `60` | An alert older than this when it reaches the bridge is not bought. |
| `auto.minPrice` | `0.5` | An alert whose price is under this many dollars is not bought ("skipped: its price … is under the floor"). `0` = no floor. |
| `auto.minRanPct` | `0` | A POP is bought only when its run's high is at least this many percent above its basis (the alert's `ran`; the script's own floor is 10). `0` = every POP. While it is set, an alert that does not carry `ran` is not bought. The operator's: `12`. |
| `auto.minRvol1` | `0` | A POP on a stock of the dashboard's Momentum list is bought only when the list's RVol 1m of that stock is at least this many percent at the alert. `0` = no such rule. A stock that is not on the list has no such reading, and the rule does not apply to it. The operator's: `12000`. |
| `auto.maxBandWidthPct` | `0` | The Bollinger filter. A POP is bought only when the band (20, 2, on the 1m candles) stood no wider than this three candles before the POP candle: upper line to lower, in percent of its middle (the alert's `bbw`, sent by script v51 and later). `0` = no such rule. While it is set, an alert that carries no reading is not bought. The operator's: `9.6`. |
| `auto.needCloseOverBand` | `false` | A POP is bought only when its candle closed over the band's upper line (the alert's `bbo` above 0, script v51). While it is set, an alert that carries no reading is not bought. |
| `auto.logQuotes` | `false` | For the log alone: after each yellow POP is decided (bought, would be bought or skipped), the stock's live bid and ask are read from TWS once and written as an `auto_quote` line with the spread. A read: no decision and no order waits for it, nothing is decided by it. It needs TWS connected and real-time data for the stock; without them the line has no prices, or there is no line. |
| `auto.saveCandles` | `false` | For the data alone: the one-minute candles (trades, every session) of every stock that had a yellow POP, a BK decision or (since 2026-12-02, for the 3-minute alert, where most POPs are gray) a gray POP, for its day and the trading day before it, are read from TWS three hours after its last POP and kept in `logs/candles/<New York date>/<TICKER>.json`. The day before is there so that a band or an average of the chart can be worked out for the day's first minutes too. A read and a file: no order, no market-data line, nothing waits for it. It needs TWS connected when a stock's three hours are up (or later: what was missed is fetched after the next start, for today and yesterday). |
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

## Chase

For a buy that has not filled because the price ran away from it. `POST /chase { order_id }` moves it, once per click:

- New limit = TWS's ask at the click (one snapshot, 0.8 s at most) + `limitOffsetPct`, rounded like every buy limit.
- The cap is the one a new order has, against the order's own alert price: more than `maxChasePct` above it and nothing is sent ("the ask 0.5310 + 1% is 6.2% past the alert (the limit is 3%)", code `chase`).
- A chase only moves the limit up. If the new limit is not above the current one, nothing is sent (`no_change`).
- The exits move with the buy, so the bracket keeps its distances: the take-profit is worked out again from the new limit; so is the stop, when it came from `stopPct`. A stop that came from the alert stays where it is. An exit that has already ended in TWS is left alone.
- The quantity stays what it is. A change never carries more shares than TWS last reported for that order (so an order you made smaller by hand in TWS is not made bigger again).
- At most `order.maxChases` chases per order (`chase_limit`), and none within 300 ms of the last change to the order (`too_soon`).
- It needs what an order needs: TWS connected and online, not halted, `enabled`, `paperOnly`. The daily order count, the ticker's duplicate window and `maxNotionalUsd` do not apply: it is the same order and the same shares.

Which buys: one the bridge placed today (New York date) that is still working with something left to fill. A filled buy is `already_filled`; a cancelled one, or one being cancelled, is `already_done`. A stop entry is never chased while it works (`not_chaseable`, before any other check): its buy is a stop-limit, and a chase would put a limit buy in its place.

How it is sent: a change to an order is the whole order again under its own id, with the new price. A chase is up to three such messages, in this order: **the buy, then the take-profit, then the stop**. The buy goes first because its price is what the click is for, and because of what a failure part-way leaves: the buy at its new limit with an exit still at its old, lower price, which is a bracket with a wider stop or a nearer target than intended, never one whose stop sits above the buy.

When something goes wrong:

- A message cannot be sent (the connection): the ones before it stay sent, the ones after it are not tried, `/orders` shows exactly that, and the answer says which leg is where (`send_failed`).
- TWS refuses a change: that leg goes back, on the book, to the price TWS still has, and `error` on the order says what TWS said. A refused change is not a refused order: nothing is cancelled. If it was the buy's change that was refused, the answer is 502 `tws_refused`; the exits may have taken theirs, and `/orders` shows where they are.
- The buy fills while the chase is on its way: TWS refuses the change to the buy (it has filled) and may take the changes to the exits. The answer is then a normal one with `status: "Filled"`, the limit the buy really had, and the exits where TWS has them, which can be a little higher than a bracket built from the fill would have them.
- Nothing is sent a second time, and nothing is moved back on its own. The next click is a whole new chase from where things stand.

`sent` in `/orders` holds the current prices and `sent.first_limit`, `first_take_profit`, `first_stop`, `first_stop_limit` the ones the bracket was placed with. The current prices also follow TWS's own report of an order, so a buy you drag in TWS is chased from where you dragged it.

## Sell

For getting out now. `POST /sell { order_id }` sells what that order bought and still holds:

- Limit = TWS's bid at the click (one snapshot, 0.8 s at most) − `order.sellOffsetPct`, rounded down to the tick. It is a marketable limit: it should fill at the bid, and the limit is the worst price accepted.
- Quantity = what the order still holds by the bridge's book (bought, less what its take-profit, its stop and earlier sells have sold), and never more than **the account's position in that stock, read from TWS at the click**. If TWS does not report the position within 1 s, nothing is sent (`no_position`). If the account holds none, nothing is sent (`nothing_to_sell`). With several accounts in one login the smallest position counts.
- It never adds a second way out next to one that is working:
  - **The bracket's exits are alive** (the usual case): no order is added. The take-profit leg is moved down to the sell limit. It fills, and TWS cancels the stop with it, as it does when a take-profit fills at its target. `via: "take_profit"`.
  - **The exits are gone** while shares are held: one plain `SELL LMT` (`DAY`, `outsideRth` as configured) for the held quantity. `via: "new_order"`.
  - **A sell is already working** (you clicked before and it has not filled): that same order is moved to the new bid − offset. It moves down only (`no_change` otherwise), not within 300 ms of the last move (`too_soon`), and at most `order.maxChases` times (`chase_limit`).
- If the buy is only part-filled and still working, its unfilled rest is cancelled first, and the sell waits (1.5 s at most) for TWS to confirm that. TWS may take the exits with the buy or keep them for the shares that filled; the bridge gives it a moment (0.25 s) to say which, then moves the take-profit (for the filled quantity) or places the sell order, as above. If the cancel is not confirmed in time, nothing is sold and the answer is 504 `cancel_pending`: click again.
- If only a stop is left (no take-profit in the bracket, or it was cancelled by hand), the stop is cancelled first and confirmed cancelled before the sell order goes in, so the two cannot both sell.
- A halt does **not** block `/sell` (or `/cancel`), and neither does `enabled: false`: getting out is always possible. It needs TWS connected and online, and `paperOnly` holds. The daily order count does not apply.

When something goes wrong, nothing is sold twice and the book does not claim a sell TWS does not have: a refused move puts the order's price back on the book; a refused new sell order is cancelled once by its id, so the book ends with TWS's own word on it, and the next click can place another. The answer is 502 `tws_refused` with TWS's words.

Each item of `/orders` has `held_qty` (what a sell would sell) and, once Sell was clicked, `exit`: `{ via, order_id, qty, limit, first_limit, bid, reprices, sent_at, status, filled_qty, avg_fill_price, exit_pct }`. `status`, `filled_qty` and `avg_fill_price` are those of the order doing the selling; `exit_pct` is its average price against the buy's average fill (negative = sold lower).

What the bridge cannot know: shares you sold by hand in TWS. Its book still counts them as held, and the position check is what stops a second sale. If you close a position by hand, cancel that bracket's take-profit and stop in TWS too: an exit left working on a position that is gone is the one way this setup can go short, and the bridge cannot see that one (see the next section for the ones it can).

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

## Live accounts

The bridge refuses to place orders on a live account until you set `"paperOnly": false` in `config.json` by hand and restart it. There is no way to change that from the dashboard or over HTTP. For a live login also set `tws.port` to TWS's live port (`7496`).

The automation has a second lock of its own, `"auto": { "paperOnly": true }`, which is the default also when the file has no `auto` section. With `paperOnly` off and `auto.paperOnly` on, your clicks trade the live account and the automation places nothing on it.

Try it on the paper login first: one focus, one preview, one small order, one cancel.

## The log

`logs/YYYY-MM-DD.jsonl`, one file per New York date, one JSON object per line: the requests with their results, every order with the alert's price, the computed prices and the order ids, every status change, every fill with `slip_pct` (the average fill against the alert's price), every message from TWS about an order. The token is never written.

A chase and a sell are logged like an order, before anything is sent (one that cannot be written down is not sent):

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
- `auto_back` (with `auto.backWatch`): one per BACK alert the BK channel judged (none for the BACK of a gray POP): the fields of an `auto_decision` line (`price` is the BACK's own; `vol_x`, `rvol1`, `rvol5`, `ran_pct`, `bb_w`, `bb_over` and `body_pct` are its POP's readings as the BACK's message repeats them), with `stage: "back"`, `since_n` (candles after its POP), `touched` (the level it touched, when the script fires at the touch), `at_close` (true for a BACK sent at its candle's close above the basis, script v55), `pop_price` and `pop_at` (the POP the bridge measured it against, yellow, or gray with `auto.backAnyPop`; null when it heard none). `action` is `placed`, `would_place`, `skipped` or `failed`; `reason` is one of `outside_hours`, `late`, `no_time`, `no_price`, `under_min_price`, `no_since`, `not_at_close`, `far`, `no_pop`, `above_pop`, `wide_band`, `not_green`, `ticker_done`, `ticker_busy`, `day_full`, `window_closing`, `chase`, a blocker's code (`halted`, `tws_down`, …) or a refusal's (`too_expensive`, `too_many_shares`, `duplicate`, …); `text` starts with "BK: "; `order_id` is the buy's when placed; `plan` holds `trigger` (the price the buy was worked out from: the line, or the ask or the alert's price under it), `limit`, `qty`, `take_profit`, `stop` and `good_until`. A placed BK's order is an `order_placed` line like a POP's, with `asked.stage: "back"`, `entry: "now"` and a `good_till_date`.
- `order_placed` of an automation order has `source: "auto"` (a click's has `"click"`).
- `auto_watch`: the exit watch on one order: `what` is `watching` (it holds shares; a quote stream was asked for), `tp_crossed` or `stop_due` (with the `level`, the `last` price and the `bid`), `cleared` (the wait ended and nothing was sent: the bid was back above the stop, or back under cost for a take-profit, or the exit was gone), `flat` (it holds nothing any more, after one of those), `no_quotes` / `quotes_silent` (no live prices for it from TWS), `gave_up` (a sell that cannot go through: the account does not hold the shares).
- `auto_stop`: the watch moved the stop of a position: `why` (`to_entry`, `fit` = made to fit what is held after the take-profit sold, `trail`), `stop`, `stop_limit`, `qty`, `via` (`moved` = the stop order changed, `placed` = it was gone and a new one was placed), `cost`, `hi` (the highest trade seen: what sends the stop to the entry) and `hi_bid` (the highest bid seen: what it trails). With it comes the bridge's own line, `stop_moved` (`from` and the new `prices`) or `stop_placed` (`replaces`). `auto_stop_failed`: a move that did not go out, with its `code`, once per code; `stop_move_failed`: a message that could not be sent; `stop_cleanup`: a stop of the watch's own that TWS answered with an error was cancelled by its id (no second one is placed until TWS has answered that).
- `auto_watch` with `what: "stop_by_hand"`: the stop was cancelled by hand; the watch leaves the stop of that order alone from there. `what: "stop_gave_up"`: five stop moves in a row were refused; the watch tries no more stop orders for it, and the order's `note` says to look at it in TWS (if no stop is working, the bridge still watches the place it should have and sells at the bid when the bid gets there).
- `auto_watch` with `what: "target_sold"`: a take-profit that had been passed over has sold its part; what is left is the trailing stop's.
- `cancel` with `why`: a waiting buy of the automation cancelled at a halt, when it was switched off or to watch only, or when its range had its trades.
- `auto_range_full`: a range's last trade filled while buys of that range were still waiting: `start` / `end` (the range, as set), `trades` (filled in it by then), `max_trades` and `cancelled` (the ids of the buys a cancel went out for; empty while TWS is not connected), and `channel: "back"` when it is the BK channel's range (each channel fills its own range and cancels only its own waiting buys). Written once per batch of cancels; a buy that fills before its cancel arrives counts as a trade and is watched like any other.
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
| `POST /order` | `{ ticker, alert_price, alert_stop?, qty?, stage?, alert_at?, alert_id?, entry? }` | `{ order_id, ticker, entry, qty, sizing, limit, trigger, good_until, take_profit, stop, stop_limit, price_from, note, status }` |
| `GET /orders` | – | today's orders (New York date), newest first |
| `POST /cancel` | `{ order_id }` | `{ order_id, status }` |
| `POST /chase` | `{ order_id }` | `{ order_id, limit, take_profit, stop, stop_limit, chases, status }` |
| `POST /sell` | `{ order_id }` | `{ order_id, qty, limit, status, via }` |
| `POST /halt` | `{ halted }` | `{ halted }` |
| `GET /auto` | – | the automation: `{ mode, blocked, blocked_text, window, rule, feed, today, decisions }` |
| `POST /auto` | `{ mode }` | the same, after the switch |
| `POST /auto/feed` | `{ server, token }` | `{ paired: true, server }` |

Notes on the calls:

- **`/auto`**: `mode` is `"off"`, `"watch"` or `"on"`. `blocked` says why it would place nothing right now (`off`, `watch`, `disabled`, `halted`, `tws_down`, `tws_offline`, `not_paper`, `no_feed`, `outside_hours`, `day_full`, `no_slot`), `null` when the next yellow POP is bought; `blocked_text` is the same in words. `windows` are the day's ranges in the order of `config.json`, each with `start` / `end` as set (New York), `start_at` / `end_at` as today's instants, `open`, `amount_usd`, `budget_usd`, `max_trades` (`budget_usd ÷ amount_usd`) and today's `placed`, `trades` (filled) and `waiting` in it. `window` is one of them without the amounts and counts: the open range, else the next one of today, else the last (kept for a page from before the ranges). `rule` is the `auto` settings in use (among them `max_waiting`, `min_price`, `min_ran_pct`, `min_rvol1`, `max_band_width_pct`, `need_close_over_band`, `take_profit_portion`, `stop_to_entry_at_pct` and `trail_pct`); its `amount_usd`, `budget_usd`, `max_trades` and `slots` (the same number as `max_trades`) are those of the range `window` names. `feed` is the alert stream: `paired` (the bridge has been told where it is), `server`, `state` (`off`, `connecting`, `connected`, `retrying`, `unauthorized`), `connected_at`, `last_event_at`, `error`. `today` counts the yellow and gray POPs seen and, over all ranges, the buys `placed`, the `trades` (filled), those `waiting` and `held`; `slots_free` is the waiting places left (`max_waiting` less `waiting`) while a range is open that has not had its trades, else 0 (it does not look at the day's order limit: `blocked` does). `decisions` are today's, newest first, at most 100, each as its `auto_decision` log line; the BK channel's are among them, each as its `auto_back` line (`stage: "back"`). `back` is the BK channel: `watch` (whether it is on), `buy` (`auto.backBuy`), `max_candles`, `max_band_width_pct`, `need_green_pop`, `any_pop`, `need_close`, `exit` (`"back"` or `"pop"`), `per_ticker`, `limit_pct`, `take_profit_pct`, `stop_pct`, `valid_sec`, `max_chase_pct`, `would_place` (how many BKs it would have bought today), and its own orders: `placed` and `trades` (filled) today, `waiting` now, `held` (positions, any day). `today`'s counts and `windows` are the POP channel's alone. `POST /auto` takes `{ mode }` and nothing else; it takes effect at once and is saved to `state.json` (500 `not_saved` if that fails, with the mode changed all the same).
- **`/auto/feed`** is the dashboard telling the bridge where the alerts are: `server` must be one of `allowedOrigins`, `token` is the one the server gave for its alert stream. It is kept in `state.json` and never logged.

- **`/status`**: `tws.connected` means the socket to TWS is up and TWS has finished its handshake. `tws.accounts` are masked (`DU…67`); `tws.paper` is true when every one of them starts with `D`. `tws.offline` is true while TWS is connected to the bridge but says it has lost IB's servers: orders are refused (`tws_offline`) until it is back, because TWS would hold them and send them later. `display_group` is the configured group; `display_groups` is what each of TWS's groups shows now, by group number: `shows` is a ticker, the raw `"<conid>@<exchange>"` while the ticker is not known, `"combo"`, or `null` for nothing (the list is empty while TWS is not connected or has not listed its groups). `order` and `limits` are the settings from `config.json`. `today.filled` counts the orders with any fill.
- **`/focus`** works when orders are disabled, halted or the account is live: it places nothing.
- **`/order`**: `ticker` is upper-cased and must look like a US symbol. `alert_price` and `alert_stop` are JSON numbers above 0 and under 100000. `qty` is a whole number (default `order.qty`). `alert_at` is ISO text or epoch milliseconds / seconds; an alert older than 10 minutes is refused. `alert_id` is a string or a number and is kept as a string; `stage` is free text up to 40 characters. Both are stored with the order. `entry` is `"now"` (the default: a limit buy) or `"stop"` (a stop entry, see "Stop entry"); anything else is a 400.
  `entry` in the answer says which it is. For a stop entry `limit` is its limit, `trigger` its trigger and `good_until` (ISO time) when IB cancels it if nothing has filled; for a buy now `trigger` and `good_until` are `null`.
  The answer waits up to 1 s for TWS's first word: `status` is TWS's own (`PreSubmitted`, `Submitted`, …) or `PendingSubmit` when none came in time. If TWS refuses within that second the answer is 502 `tws_refused` with TWS's text.
  `sizing` says how `qty` was arrived at (`{ mode: "usd", amount_usd }` or `{ mode: "shares" }`). `price_from` is what the limit was worked out from: with `priceFrom: "ask"` it is `"ask"`, or `"alert"` when there was no live ask and `askFallback` is `"alert"`; `note` then says why ("no live ask from TWS in 800 ms: priced from the alert") and is `null` otherwise.
- **`/preview`** runs every check `/order` would, with the same body, and sends nothing: the order that would go out, or the error `/order` would give. `checks` is a list of `{ name, detail }`, one per check passed (`switches`, `account`, `alert`, `alert_age`, `shares`, `daily`, `duplicate`, `contract`, `limit`, `take_profit`, `stop`, `notional`; `alert` and `alert_age` only when the body carries `alert_id` / `alert_at`). A stop entry adds `entry` after `switches` and `trigger` before `limit`, and its `limit` check says that `maxChasePct` does not apply. `take_profit`, `stop` and `stop_limit` are `null` when that leg is switched off. `good_until` of a preview is the time a stop entry placed at that moment would have.
- **`/orders`**: each item is `{ order_id, ticker, conid, placed_at, source, asked, sizing, entry, sent, chases, status, filled_qty, avg_fill_price, slip_pct, held_qty, legs, exit, loose_exit, watch, error, note }`. `source` is `"click"` or `"auto"` (placed by the automation). `watch` is `null`, or for an automation order whose exit watch has begun to act `{ state, since, sells, last_error }`: `state` is `"tp_crossed"` or `"stop_due"`, `sells` how many sells it has sent, `last_error` why the last one did not go out (see "Automation"). `asked` is what the page sent (`alert_price`, `alert_stop`, `qty`, `stage`, `alert_at`, `alert_id`); `entry` is `"now"` or `"stop"`; `sent` is what went to TWS (`qty`, `limit`, `trigger`, `good_until`, `take_profit`, `take_profit_qty` (the shares the take-profit is for: all, or for the automation its part), `stop`, `stop_limit`, `stop_own` (true once the automation's watch has placed a stop order of its own in the bracket's stop's place), the four `first_…` prices the bracket was placed with, `price_from`, `stop_from`, `outside_rth`, `order_ids`), its prices being the current ones (`trigger` and `good_until` are a stop entry's, `null` for a buy now; a trigger moved in TWS is followed). A stop entry that IB cancelled at its time with nothing filled has `note` "expired unfilled at HH:MM:SS New York". `chases` counts the chases. `status`, `filled_qty` and `avg_fill_price` are the buy's; `legs.take_profit` and `legs.stop` carry the exits' own. `held_qty` is what the order bought and has not sold; `exit` is the last sell (see "Sell"), `null` until Sell is clicked. `loose_exit` is `true` while the order holds nothing and a sell order of its own is still working in TWS after the bridge asked to cancel it (see "What the bridge does on its own"): worth a plain warning on the page. `error` is the last message from TWS that stopped the order or a leg, or refused a change to one; `note` the last warning or notice (at first, why the price came from the alert when the ask was asked for; later, a sell order the bridge cancelled on its own). A buy that never reached TWS, or that TWS says it does not have, reads `Inactive`.
- **`/cancel`** takes the `order_id` of a buy from `/orders` that has not filled; TWS cancels its exits with it. A filled buy is refused (`already_filled`): its take-profit and stop stay in TWS. A halt does not block it.
- **`/chase`** and **`/sell`** take the `order_id` of a buy placed today and nothing else: no price and no quantity can be sent in. Both wait up to 1 s for TWS's answer to what they sent, so `status` is TWS's own and a refusal within that second is the answer (502 `tws_refused`). See "Chase" and "Sell". A stop entry that still works is not chased (409 `not_chaseable`).
- **`/halt`** is the off switch, saved to `config.json`. `paperOnly` and `enabled` cannot be changed over HTTP.

One order per alert: when `/order` (or `/preview`) carries an `alert_id` that an order placed today already carries, it is refused with `duplicate_alert` and the text "this alert already has an order (order 123, RAYA, 04:27:31 New York)". This holds across tabs, reloads and a restart of the bridge. An alert is used up only while its order is still working, or once anything of it has filled. An order that has ended with nothing filled frees its alert, whoever ended it: you cancelled it (from the dashboard or in TWS), TWS refused it, or it could not be sent. "Ended" means TWS has confirmed it (`Cancelled`, `Inactive`); while a cancel is only asked for (`PendingCancel`) the buy can still fill and the alert stays taken. A cancelled order that had a partial fill keeps its alert. A cancelled order still counts toward `maxOrdersPerDay`, and the same ticker inside `duplicateWindowSec` is refused separately (`duplicate`), with or without an `alert_id`.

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
