# EMA cross over VWAP — research

The 📐 script's fourth setup (v35, `docs/vwap-setup.md` §18): the EMA 9 of 3m closes crosses above
the session VWAP. Measured on our own data: every Momentum row, 1m bars from the 20s snapshots, the
poller's session VWAP.

## Which crosses are false, and does a filter help? (2026-11-13)

The operator, on PARA (3m chart, 11-12 / 11-13): "is there anyway we can filter/optimize the false
ones?", with a video whose optimized settings (ADX 36, a 60-minute window, a 1.5 ATR stop, a 3R
target) made money on 35 trades and lost on 287.

```bash
cd apps/api/scripts/research/ema-vwap
# rows.csv.gz from ../vwap-pullback/export-rows.sql
python ema_vwap_study.py rows.csv.gz            # 3m candles, EMA 9
python ema_vwap_study.py rows.csv.gz --tf 5
```

`ema_vwap_study.py` replays the v35 rule on 08-14 → 11-13 (17,110 ticker-days, 3,768 crosses on 3m
candles, 58 a day) and splits the days: in sample before 10-09, out of sample from it. A filter
counts only if it helps in both.

- **false** = a candle closes back under the VWAP within 5 candles of the cross.
- **A** = exit when a candle closes under the EMA (the video's exit), in % per trade.
- **B** = a stop a tick under the lower of the cross candle's low and the VWAP, a 2R target, 20
  candles, in R (as the VB studies).

| 3m candles | in sample | | | out of sample | | |
|---|---:|---:|---:|---:|---:|---:|
| | false | A | B | false | A | B |
| all crosses (2,052 / 1,716) | 49% | −0.50% | −0.20R | 47% | −1.31% | −0.22R |
| 04:00–07:00 ET (230 / 124) | 64% | −2.15% | −0.42R | 60% | −2.77% | −0.45R |
| 09:30–11:00 (386 / 300) | 48% | −0.91% | −0.06R | 46% | −1.82% | −0.05R |
| 3+ flips in the 20 candles before (318 / 287) | 54% | −0.63% | −0.23R | 56% | −1.66% | −0.33R |
| ADX ≥ 36, the video's filter (248 / 232) | 48% | −0.92% | −0.30R | 47% | −1.27% | −0.33R |
| volume ≥ 2× its last 20 (590 / 441) | 43% | −1.27% | −0.14R | 49% | −2.08% | −0.27R |
| RSI ≥ 65 (616 / 495) | 34% | −0.09% | −0.17R | 35% | −1.78% | −0.26R |
| **under ≥ 5 candles + at most 2 flips + not before 07:00** (1,253 / 1,053) | **44%** | −0.26% | **−0.16R** | **41%** | −1.08% | **−0.16R** |
| what that rule drops (799 / 663) | 57% | −0.88% | −0.26R | 57% | −1.66% | −0.31R |
| the rule, regular hours only (733 / 678) | 42% | −0.08% | −0.13R | 41% | −0.92% | −0.07R |

- **About half of the crosses are false, and the plain cross loses** by either exit, in both halves.
  No filter makes it profitable.
- **Three things separate the worse crosses steadily, in both halves and on 5m candles too:**
  - the hour: before 07:00 ET is the worst by far, and 09:30–11:00 is about break-even by R;
  - chop: the more EMA / VWAP crossings in the 20 candles before, the more false (none 43%,
    two 53%, five or more 64%);
  - a short stay under the line: fewer than 5 candles under it before the cross is 56–62% false,
    5 or more about 44%.
- **The rule built from those three** keeps 61% of the crosses. The ones it drops are false 57% of
  the time in both halves, against 41–44% for the ones it keeps; B goes from about −0.21R to −0.16R.
  Built as script v36's filter.
- **The video's ADX filter does nothing here**, and neither does the cross candle's volume (it helps
  in sample and not out of it). A high RSI or a 20-candle-high close cut the false rate but not the
  result: fewer quick failures, a worse entry.
- **The video's exit (a close under the EMA) does worse than a stop and a target** on these names: one
  candle can close far under the EMA.
- **5m candles** (2,149 crosses): all crosses −0.14R / −0.12R; the rule 41% / 41% false; 09:30–11:00
  with the rule +0.08R / +0.04R on 157 / 94 trades, too few to lean on.

## Is the pullback after the cross a better entry? (2026-11-13)

The operator, looking at v36's marks on PARA: "maybe, pullback or bounce from ema and/or vwap can
help?"

```bash
python ema_pullback_study.py rows.csv.gz                 # 3m candles, an entry within 10 candles
python ema_pullback_study.py rows.csv.gz --wait 20       # also --wait 5, --tf 5, --tol-ema 0.5 --tol-vwap 0.5
```

`ema_pullback_study.py` takes the same crosses and, for each, the first entry within 10 candles
after the cross candle. A candle closing under the VWAP before it ends the wait.

- **cross** = the cross candle's close (what v35 / v36 announce).
- **next** = the first later candle closing green above the EMA, no touch needed (the control: is it
  the pullback that helps, or only the waiting?).
- **ema** = a candle's low comes down to the EMA, then that candle or a later one closes green above
  the EMA. **vwap** = the same against the VWAP (a low within 1% above it). **either** = whichever
  comes first.
- B's stop is a tick under the lowest low from the touch to the entry candle; target 2R, 20 candles.
- **per cross** = the entry's share of the crosses × its average R: what waiting is worth per signal.

| 3m candles, all crosses | in sample | | | | out of sample | | | |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| | share | false | B | per cross | share | false | B | per cross |
| cross | 100% | 49% | −0.20R | −0.19R | 100% | 47% | −0.22R | −0.20R |
| next (no touch) | 56% | 36% | −0.20R | −0.10R | 52% | 34% | −0.11R | −0.05R |
| ema | 40% | 36% | −0.09R | −0.03R | 37% | 35% | −0.07R | −0.02R |
| vwap | 36% | 42% | −0.14R | −0.05R | 36% | 38% | −0.00R | −0.00R |
| **either** | **44%** | **37%** | **−0.10R** | **−0.04R** | **43%** | **35%** | **−0.06R** | **−0.02R** |
| either, strong crosses only | 46% | 34% | −0.10R | −0.04R | 44% | 32% | −0.04R | −0.01R |
| either, weak crosses only | 42% | 42% | −0.09R | −0.03R | 41% | 41% | −0.10R | −0.04R |

- **The bounce is a better entry than the cross, in both halves:** about a third of them fail fast
  instead of half, and the loss per trade is under half. It holds on 5m candles (either: −0.10R /
  −0.08R against −0.14R / −0.12R), with a 5 or a 20 candle wait, and with tighter touches.
- **It is the pullback, not only the waiting:** the control (the next green candle) is no better
  than the cross per trade in sample (−0.20R).
- **Waiting costs little.** The crosses that never give a bounce are mostly the failures: buying the
  cross on those was false 68–71% of the time and −0.54R / −0.56R. That split is hindsight (a close
  under the VWAP is what ends the wait), but it shows the runs that get away are few (7–9% of them
  reach 2R first).
- **Still not an edge on its own.** No version is positive in both halves; 09:30–11:00 on strong
  crosses is positive out of sample only (+0.07R to +0.25R on under 100 trades).
- A bounce after a weak cross fails fast more often (41–42% against 32–34%), so v37 keeps those quiet.
- Nothing in the buckets (how long after the cross, how far price ran first, how far the EMA sits
  above the VWAP) separates the better bounces in both halves.

Built as script v37's BOUNCE (`docs/vwap-setup.md` §18.2).

Limits: bars exist only while a name is on our screen, and each run warms up 15 candles, so a
cross in a name's first 45 minutes on the screen isn't counted (TradingView's EMA carries over from
the day before); our VWAP starts when the name reaches the screen; 1m bars from 20s snapshots; ideal
fills; the session line only.

## Is the cross better with the MACD positive? (2026-11-15)

The operator: "can we measure the EMA Cross setup with MACD, so, for example, 1 or 5 min chart, 9
ema must cross the session vwap and macd line must be above the signal line and zero line and its
histogram must be green, so macd must be positive when ema crosses the vwap".

```bash
python ema_macd_study.py rows.csv.gz --tf 5 --cut 2026-10-09 --yahoo <folder of cached Yahoo 5m JSON>
python ema_macd_study.py rows.csv.gz --tf 1 --cut 2026-10-09          # also --tf 3, --macd-warm 80
```

`ema_macd_study.py` takes the same crosses (08-14 → 11-14, 17,415 ticker-days) on 1m and 5m candles
and reads the MACD (12 / 26 / 9) of those candles at the cross candle's close. **BOTH** is the
operator's rule: the line above zero and above the signal (the histogram green). Our MACD starts
with a name's run on the screen, so it is read only for crosses with 35 candles of run behind them
("warm": 72% of the 1m crosses, 43% of the 5m ones). Same outcomes and the same split as above.

| in / out of sample | crosses | false | A | B |
|---|---:|---:|---:|---:|
| **1m candles**, all warm crosses | 3,895 / 3,338 | 47% / 44% | −1.07% / −1.29% | −0.39R / −0.39R |
| MACD line above zero (79% / 75% of them) | 3,075 / 2,491 | 45% / 42% | −1.08% / −1.39% | −0.39R / −0.40R |
| histogram green (85% / 85%) | 3,322 / 2,834 | 45% / 42% | −1.08% / −1.30% | −0.38R / −0.40R |
| **BOTH** (71% / 67%) | 2,766 / 2,248 | 44% / 41% | −1.08% / −1.38% | −0.38R / −0.40R |
| BOTH and the signal above zero (55% / 51%) | 2,141 / 1,700 | 44% / 41% | −1.05% / −1.35% | −0.35R / −0.40R |
| BOTH and the histogram rising (57% / 52%) | 2,203 / 1,734 | 41% / 40% | −1.08% / −1.45% | −0.35R / −0.39R |
| not both, what the rule drops | 1,129 / 1,090 | 55% / 50% | −1.06% / −1.11% | −0.40R / −0.37R |
| the v36 filter's crosses | 2,515 / 2,198 | 43% / 39% | −1.04% / −1.19% | −0.36R / −0.37R |
| the v36 filter and BOTH | 2,064 / 1,751 | 41% / 38% | −1.08% / −1.28% | −0.38R / −0.38R |
| 09:30–11:00 ET and BOTH | 505 / 413 | 43% / 40% | −0.45% / −1.29% | −0.22R / −0.19R |
| **5m candles**, all warm crosses | 532 / 418 | 47% / 44% | +0.10% / −1.31% | −0.12R / −0.14R |
| MACD line above zero (91% / 82%) | 484 / 341 | 46% / 45% | +0.18% / −1.45% | −0.11R / −0.20R |
| histogram green (83% / 80%) | 444 / 335 | 44% / 44% | +0.41% / −1.32% | −0.12R / −0.17R |
| **BOTH** (78% / 70%) | 415 / 291 | 44% / 43% | +0.51% / −1.42% | −0.10R / −0.21R |
| BOTH and the signal above zero (66% / 57%) | 353 / 239 | 43% / 43% | +0.78% / −1.19% | −0.08R / −0.15R |
| BOTH and the histogram rising (64% / 59%) | 341 / 247 | 43% / 40% | +0.77% / −1.48% | −0.13R / −0.25R |
| not both, what the rule drops | 117 / 127 | 57% / 47% | −1.37% / −1.04% | −0.16R / +0.01R |
| the v36 filter and BOTH | 359 / 239 | 42% / 39% | −0.35% / −1.11% | −0.09R / −0.17R |
| **5m, the chart's MACD** (Yahoo, 198 tickers), all crosses | 277 / 330 | 47% / 45% | −0.62% / −1.64% | −0.20R / −0.00R |
| BOTH by the chart's MACD (66% / 61%) | 183 / 201 | 40% / 43% | −0.44% / −2.11% | −0.08R / −0.02R |
| not both | 94 / 129 | 61% / 49% | −0.96% / −0.90% | −0.43R / +0.03R |

- **The MACD is already positive at about 7 crosses in 10** (66–78% by timeframe and half; 61–66% by
  the chart's own MACD on 5m). The EMA 9 can only cross up through the VWAP after price has been
  rising, which is what lifts the MACD.
- **Those crosses fail fast a little less often:** 3 points fewer false ones on 1m and 3m, 1–3 on
  5m, 2–7 with the chart's MACD. The ones the rule drops are false 50–55% of the time on 1m.
- **They don't pay better.** On 1m the result is the same with or without the rule (−0.38R / −0.40R
  against −0.39R / −0.39R). On 5m it is a little better in sample and worse out of sample (−0.10R /
  −0.21R against −0.12R / −0.14R), and out of sample the dropped crosses did better than the kept
  ones. Fewer quick failures, a later and higher entry: the same trade-off as the RSI ≥ 65 and
  20-candle-high filters above.
- **No stricter version is positive in both halves** (the signal above zero too, the histogram
  rising, with the v36 filter, by the hour). By bucket nothing moves steadily with the size of the
  line or the histogram, apart from the false rate.
- **The timeframe matters more than the MACD:** the plain cross on 1m candles loses −0.38R in both
  halves (154 crosses a day), on 3m about −0.21R (59 a day), on 5m about −0.14R (34 a day).
- **The check against the chart:** for the 198 tickers with cached Yahoo 5m bars (the continuous
  series a TradingView chart has, pre- and after-market included), our run-seeded MACD gives the
  same BOTH verdict on 89% of the warm crosses and 75% of the others, and the chart's MACD tells the
  same story (rows above).

Nothing built. Limits as above, plus: our MACD starts with the run, so the first 35 candles of a
name's time on the screen are left out of the main rows (on 5m that is its first three hours); the
Yahoo check covers the names of one week's RSI / DIP alerts, not every Momentum name, and its last
60 days only; no 1m Yahoo check (Yahoo keeps 1m bars for 30 days).

## The band's crosses: which come from a falling price? (2026-11-16)

Script v40 lets the upper Bollinger Band be the line that crosses the VWAP. The operator, a day
later, with RBNE, GP and CLRO on 1m charts: the band setups "are working very well", "But, I turned
out bb upper row moves away from price if it drops too fast, and crosses up the near vwap". A fast
drop widens the band, and its upper line rises over the VWAP while the price falls away.

```bash
python band_cross_study.py rows.csv.gz --tf 3 --cut 2026-10-09      # also --tf 1, --tf 5
```

`band_cross_study.py` takes v40's band crosses on the same data (08-14 → 11-14): the upper band of
20 one-minute closes × 2 (the operator's is on 45s candles; 1m is the nearest our bars allow),
sampled at each candle's close, against the session VWAP.

- **fell** = a candle closes under the cross candle's low within 5 candles.
- **5 later** = the close 5 candles later against the cross candle's close.
- **B** = a stop a tick under the cross candle's low, a 2R target, 20 candles, in R.

| in / out of sample | crosses | fell | 5 later | B |
|---|---:|---:|---:|---:|
| **3m candles**, all band crosses | 3,102 / 2,461 | 41% / 36% | −0.41% / −0.13% | −0.20R / −0.17R |
| green cross candle (49% / 45%) | 1,508 / 1,118 | 38% / 33% | −0.74% / −0.73% | −0.27R / −0.21R |
| red or flat candle (51% / 55%) | 1,594 / 1,343 | 44% / 39% | −0.10% / +0.36% | −0.05R / −0.07R |
| close above the VWAP (42% / 43%) | 1,311 / 1,058 | 36% / 34% | −0.80% / −0.81% | −0.32R / −0.26R |
| close at or above the band's middle (74% / 73%) | 2,286 / 1,803 | 45% / 40% | −0.64% / −0.49% | −0.28R / −0.24R |
| **close under the band's middle** (26% / 27%) | 816 / 658 | 30% / 26% | +0.22% / +0.84% | +0.21R / +0.26R |
| …and the middle falling (23% / 23%) | 710 / 564 | 28% / 24% | +0.20% / +0.74% | +0.23R / +0.26R |
| the v36 filter's crosses (52% / 49%) | 1,613 / 1,208 | 40% / 36% | −0.37% / −0.08% | −0.18R / −0.19R |
| **1m candles**, close at or above the middle | 2,598 / 2,019 | 50% / 43% | −0.57% / −0.52% | −0.47R / −0.43R |
| 1m, close under the middle (25% / 26%) | 849 / 694 | 28% / 22% | +0.35% / +0.60% | +0.31R / +0.30R |
| **5m candles**, close at or above the middle | 2,088 / 1,616 | 41% / 36% | −0.67% / −0.60% | −0.27R / −0.18R |
| 5m, close under the middle (28% / 28%) | 808 / 637 | 34% / 26% | +0.07% / +0.83% | +0.17R / +0.29R |

- **The close against the band's middle line separates the two kinds.** A quarter of the band's
  crosses have the cross candle closing under the middle: the price fell and the band widened over
  the line. On the rest the price pushed the band up.
- **The drop-made crosses are not the worse ones.** After them the price was higher 5 and 10
  candles later on average, they fell through the candle's low less often, and a stop under that
  low with a 2R target was positive, in both halves and on 1m, 3m and 5m candles. The crosses made
  by a push lost on every measure. By where the close sits in the bands: at the lower band (under
  0.1) +0.51% five candles later and +0.26R on 1,046 crosses; above the upper band −0.94% and
  −0.28R on 1,719.
- Read plainly: on names already on our screen, a fast dip tends to snap back and a pop tends to
  fade. It agrees with the other studies here (a high RSI or a 20-candle-high close made the EMA
  cross a worse entry).
- **What this can't see.** A name's bars start when it reaches our screen, and the band needs 20
  of them. The first push of a move from flat (RBNE's and GP's first candle, the ones the operator
  showed) happens before that, so the "push" rows are pops inside a run already under way.
- The v36 filter does little for the band (−0.18R / −0.19R against −0.20R / −0.17R).

Built as script v41's middle-line test (`docs/vwap-setup.md` §18.5): a band cross whose candle
closed under the middle is drawn gray and sent quietly, as the operator asked, and its message
carries the middle line, so the two kinds can be graded on live rows. Given the table, the quiet
ones may be the ones worth an alert of their own; that is for the live rows to say.

Limits as above, plus: a 1m band in the 45s band's place; the bounce after a dip is measured from
the cross candle's close with ideal fills on thin names; 20 minutes of a run are needed before the
first cross.

## The bounce off the basis line after it turns up (2026-11-25)

The operator, with the band cross's basis line (v46) set to 1 minute / 15 closes and a MACD
12 26 9 under a 1m chart, on three moves of NIVF and one of APUS: "How can I catch such moves? …
candle breaks the bb basis, the bb basis moving up, macd turned green, and price pulls back to bb
basis line and bounces and this bounce is a signal"; then: "The most important part is, bb basis
goes down (usually big drop), and after that, it starts moving up, price crosses it, and bounces
(also, macd turns green)".

    python basis_bounce_study.py rows.csv.gz [--len 15] [--wait 10] [--tol 1.0] [--cut 2026-10-09]

**The rule as measured** (1m bars; basis = SMA 15 of the closes): a close above the basis after a
close at or under it (the break); on a later bar within 10, the low comes within 1% of the basis;
that bar or a later one closes green above the basis with the basis rising and the MACD above
its signal: the BOUNCE, entry at that close. A close under the basis first ends the wait. The
fall = the basis's lowest value in the 30 bars before the signal against its highest in the 45
bars before that low.

**Outcomes:** a bar high +5% / +10% above the entry before a close under the basis; "ride" =
hold until the first close under the basis; 2R = stop a tick under the pullback's low, target
twice the distance, 30 bars.

**Data:** 08-14 → 11-20, 71 trading days of Momentum names, 23,475 BOUNCEs (about 330 a day). In
sample before 10-09 / out of sample from it.

| | a day | reach +5% | reach +10% | ride, average | 2R, average |
|---|---:|---:|---:|---:|---:|
| every BOUNCE | 313 / 353 | 10.8% / 9.1% | 4.4% / 3.4% | −0.64% / −0.77% | −0.09R / −0.13R |
| buying the break itself, same conditions | 319 / 376 | 8.0% / 7.3% | 3.2% / 2.6% | −0.79% / −1.06% | −0.18R / −0.23R |
| BOUNCE without the MACD condition | 344 / 391 | 10.5% / 8.7% | 4.2% / 3.4% | −0.62% / −0.72% | −0.10R / −0.13R |
| BOUNCE without the rising basis | 364 / 408 | 10.1% / 8.5% | 4.0% / 3.1% | −0.63% / −0.77% | −0.11R / −0.14R |
| **by the basis's fall before its low (low within 15 bars):** under 2% | 48 / 69 | 4.9% / 3.2% | 1.6% / 0.8% | −0.64% / −0.49% | −0.19R / −0.16R |
| 2% – 5% | 63 / 67 | 8.3% / 7.5% | 3.3% / 2.3% | −0.63% / −0.84% | −0.13R / −0.19R |
| 5% – 10% | 38 / 32 | 11.5% / 11.1% | 4.3% / 3.4% | −0.59% / −1.18% | −0.02R / −0.12R |
| **10% and over** | 24 / 21 | **18.7% / 20.5%** | **8.7% / 8.7%** | −0.51% / −0.86% | −0.01R / +0.03R |
| fall of 5%+, day change +60% and over | 15 / 10 | 21.9% / 22.3% | 11.0% / 11.1% | −0.30% / −0.94% | −0.03R / +0.01R |

**Read:**

- **The fall is the condition that counts**, as the operator said. The share of BOUNCEs that go
  on to +5% rises with it in both halves, from 3–5% after no fall to 19–21% after a fall of 10%
  or more, and +10% from 1–2% to 9%.
- **The MACD and the rising basis add nothing measurable**: without either the numbers are the
  same. A green close above a 15-bar average nearly implies both.
- **Waiting for the pullback beats buying the break**, a little, in both halves.
- **It is still not an edge.** After a 10% fall four in five BOUNCEs close back under the basis
  before +5%; riding the line loses 0.5–0.9% on average (a fifth of the rides end up); with a
  stop under the pullback's low and a 2R target it is about break-even.
- 09:30–11:00 and the pre-market do better than midday on +5% (14–18% against 6–8%) and no
  better in R; price above or under the VWAP, the signal bar's volume, and how long the price
  sat under the basis make no consistent difference.

**Limits:** 1m bars from ~20-second snapshots, so wicks are understated and touches undercounted
(the chart sees more BOUNCEs than this); names already on the Momentum screen (NIVF at $0.02 and
APUS that day are not in the data); ideal fills at the close; no spread.

**Built the same day as TURN** (script v47, `docs/vwap-setup.md` §21): the fall as its main
input (10% by default), the MACD a switch, about 20 a day on Momentum names.

### The first pullback after a pop (2026-11-26)

The operator's next question, with SVRE, ZNB, APUS and WHLR on 1m charts: "these moves are
initial pop, and their first pullback to bb basis row … how to catch such pullbacks?" The same
break → touch → bounce, with a different thing before it: no fall, but a run. Two measures of the
run between the break and the pullback: `stretch`, the furthest a high got above the basis, and
`pop`, the highest high against the break candle's open. Tables 12–15 of the script.

    python basis_bounce_study.py rows.csv.gz --wait 20

(20 bars: the first pullback after a pop comes later than after a turn.) 24,468 BOUNCEs, in
sample / out of sample:

| the price ran above the basis before the pullback | a day | reach +5% | reach +10% | ride, average | 2R, average |
|---|---:|---:|---:|---:|---:|
| under 2% | 245 / 283 | 8.7% / 6.7% | 3.1% / 2.1% | −0.58% / −0.61% | −0.09R / −0.13R |
| 2% – 5% | 64 / 68 | 15.9% / 14.6% | 7.5% / 6.4% | −0.88% / −1.27% | −0.08R / −0.14R |
| 5% – 10% | 13 / 16 | 22.5% / 22.5% | 11.2% / 10.8% | −1.19% / −1.72% | −0.19R / −0.13R |
| 10% – 20% | 3.0 / 3.4 | 29.4% / 34.0% | 17.6% / 17.9% | −1.00% / −1.69% | −0.05R / −0.11R |
| **from a flat base** (no 5% fall before), ran 5% – 10% | 9 / 11 | 24.5% / 22.9% | 11.1% / 11.3% | −1.30% / −1.57% | −0.17R / −0.15R |
| from a flat base, ran 10% and more | 2.6 / 2.7 | 29.1% / 39.8% | 19.4% / 24.1% | −1.21% / −1.67% | −0.03R / −0.15R |
| from a flat base, ran 5%+, day change +60% and over | 4.1 / 3.9 | 32.5% / 38.5% | 17.2% / 24.6% | −0.77% / −0.43% | −0.13R / −0.01R |

**Read:**

- **The size of the pop counts, as the fall did for TURN**: the further the price ran above the
  basis before coming back, the more often the bounce goes on, in both halves. After a run of
  5%+ about a quarter reach +5% and one in nine +10%; after 10%+ about a third and one in five.
  That is more often than after a 10% fall (one in five and one in eleven).
- **The failures are bigger too.** Riding the basis loses 1–1.7% on average (median −2% to −3%),
  and with a stop under the pullback's low and a 2R target it is −0.03R to −0.19R. More hits,
  larger losses: not an edge either, and a little worse than TURN on risk.
- 09:30–11:00 and names up 60%+ on the day do best on +5% (a third and more); a pullback more
  than 10 bars after the break is stopped less often (a third against a half) and no better in R.
- About 13 a day at a 5% run on Momentum names, about 3 at 10%.

Limits as above; in particular a pop's wicks are where our 1m bars from snapshots are weakest.

**Not built.** It would be TURN's state machine with the run in the fall's place and a longer
wait.

### Chasing the pop itself (2026-11-26, `pop_study.py`)

The operator's follow-up: "but, now, I'm thinking how to catch them up, while the initial pop is
moveing too fast". Measured: buying the pop's first candle, against waiting for its first
pullback, and whether a faster trigger helps.

    python pop_study.py rows.csv.gz [--up 2] [--flat 6]

**Pop** = the first green 1m candle that closes at least 2% above the basis (as it stood a
candle before) off a flat base (the 15 candles before ranged at most 6% of the basis). About 230
a day on Momentum names; 16,307 in 71 days. In sample / out of sample; "reach" = before a close
under the basis; "fails fast" = that close comes within 5 candles.

| buying the pop candle's close | a day | reach +5% | reach +10% | fails fast | ride, average | median further high |
|---|---:|---:|---:|---:|---:|---:|
| all pops | 226 / 234 | 15.5% / 13.6% | 6.1% / 4.8% | 35% / 38% | −1.04% / −1.40% | +0.8% / +0.5% |
| the candle closed 3–5% above the basis | 64 / 70 | 18.0% / 15.6% | 7.7% / 5.7% | 31% / 35% | −1.26% / −1.74% | +1.1% / +0.5% |
| 5–8% above | 12 / 15 | 24.6% / 17.8% | 9.7% / 7.5% | 26% / 31% | −2.22% / −2.60% | +1.2% / +0.2% |
| 8% and over | 3.0 / 3.5 | 40.3% / 32.7% | 21.8% / 17.8% | 23% / 29% | −1.50% / −4.44% | +1.8% / +0.1% |
| volume 3–10× the 20 candles before | 51 / 49 | 18.9% / 15.7% | 7.6% / 5.8% | 27% / 31% | −0.92% / −1.32% | +1.2% / +0.9% |
| day change +60% and over | 26 / 19 | 24.0% / 22.2% | 9.2% / 9.6% | 32% / 37% | −0.50% / −1.24% | +1.6% / +1.4% |

| the same pops, entered at the first pullback's bounce | share with one | reach +5% | reach +10% | ride, average | entry vs the pop close |
|---|---:|---:|---:|---:|---:|
| all pops | 50% / 46% | 12.8% / 11.1% | 4.8% / 4.1% | −0.63% / −0.83% | +0.0% / +0.0% (median) |

| a faster trigger: the first ~20-second snapshot at the level | a day | reach +5% | fails fast | ride, average |
|---|---:|---:|---:|---:|
| at 2% above the basis, every trigger | 377 / 393 | 13.9% / 12.7% | 40% / 42% | −1.13% / −1.42% |
| …of which the minute then closed as a pop (60%) | 226 / 234 | 17.1% / 15.4% | 35% / 37% | −0.79% / −1.18% |
| …of which it did not (40%) | 151 / 159 | 9.2% / 8.7% | 48% / 48% | −1.63% / −1.78% |
| at 5% above the basis, every trigger | 43 / 53 | 27.0% / 20.1% | 25% / 30% | −2.00% / −2.85% |

**Read:**

- **By the time a candle confirms a pop, the typical pop is spent.** The median further high
  before a close back under the basis is under 1%; over a third close back under it within 5
  candles; buying the pop candle's close loses 1.0–1.4% on average. Bigger pop candles go on more
  often (a third to 40% reach another +5% after an 8% candle) and lose more on average.
- **A faster trigger doesn't fix it** at the speed our data can see (~20 seconds): it fires 60%
  more often, the extra triggers are the pops that didn't hold (ride −1.6% to −1.8%), and where
  the minute did hold, its close is a median 0% above the snapshot that triggered.
- **The first pullback costs nothing in price and loses less.** Half the pops give one, a median
  4 candles later, at a median 0% from the pop candle's close; its average is −0.6% / −0.8%
  against −1.0% / −1.4% for the chase. Of the pops that never pull back, about one in ten goes
  +5% (5% of all pops): that is all the chase gains.
- Volume on the pop candle (3×+) and a name up 60%+ on the day cut the fast failures a little;
  neither makes the chase positive.

**Limits:** ~20-second snapshots (a pop's first seconds are invisible here, and so is anything a
hotkey could do inside them); names already on the Momentum screen (a first pop from nowhere is
not in the data); ideal fills at a moment when spreads are widest.

**Not built.** What it supports: a POP alert as a heads-up (open the chart, be ready), and the
first pullback's bounce as the entry.

### POP and BACK as built (script v48, 2026-11-26, `pop_back_study.py`)

The operator's answer to that: "yes, lets do that". Before writing the script section, the rule
it would use was run on the same bars, to choose the POP's threshold and to know how many alerts
a day it sends. The script's section 9 (`docs/vwap-setup.md` §22) is this rule.

    python pop_back_study.py rows.csv.gz [--up 10] [--wait 20] [--tol 1] [--macd 1] [--cap 3]

**Run** = closes above the basis (SMA 15 of 1m closes), from the close that crossed above it to
the first close under it. **POP** = the first candle of a run by which a high has reached `up` %
above the basis; one per run. **BACK** = after the POP candle, a low within 1% above the basis,
then that candle or a later one closing green above the basis with the basis rising and the MACD
(12 26 9) above its signal, within 20 candles of the POP. Stop = a tick under the lowest low
after the run's highest high. In sample / out of sample; "capped" = after 3 a day per ticker.

| the POP's threshold | POPs a day | capped | a BACK follows | BACKs a day | reach +5% | reach +10% | stopped | 2R, average |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 5% | 109 / 129 | 66 / 72 | 34% / 32% | 38 / 42 | 20.8% / 23.1% | 10.6% / 10.9% | 33% / 27% | −0.22R / −0.22R |
| 8% | 50 / 57 | 38 / 40 | 31% / 29% | 15 / 17 | 27.0% / 28.1% | 14.0% / 15.6% | 30% / 24% | −0.11R / −0.14R |
| **10%** (built) | 33 / 37 | 28 / 29 | 28% / 27% | 9.5 / 9.8 | 28.7% / 34.9% | 15.5% / 20.4% | 32% / 23% | −0.08R / −0.05R |

At 10%, by what the run did and when the BACK came:

| BACKs at 10% | a day | reach +5% | reach +10% | 2R, average | the stop's distance, median |
|---|---:|---:|---:|---:|---:|
| the run's high got 10–20% above the basis | 8.2 / 8.3 | 29.3% / 34.6% | 14.9% / 18.3% | −0.07R / −0.05R | 3.3% / 3.8% |
| 20% and over | 1.3 / 1.5 | 25.0% / 36.2% | 19.2% / 31.9% | −0.19R / −0.08R | 3.9% / 6.5% |
| 1–3 candles after the POP | 1.4 / 2.1 | 36.8% / 37.5% | 22.8% / 18.8% | +0.05R / −0.07R | 4.1% / 4.7% |
| 4–8 candles after | 5.2 / 4.6 | 27.4% / 32.4% | 13.9% / 19.0% | −0.10R / −0.05R | 3.2% / 3.5% |
| 9 and later | 2.9 / 3.2 | 27.0% / 36.7% | 14.8% / 23.5% | −0.12R / −0.05R | 3.5% / 4.4% |
| 09:30–11:00 New York | 2.5 / 2.2 | 33.7% / 37.7% | 17.3% / 21.7% | −0.08R / +0.02R | 3.9% / 3.4% |
| 16:00–20:00 | 1.4 / 1.6 | 25.9% / 24.5% | 13.8% / 20.4% | −0.19R / −0.17R | 2.9% / 3.9% |

**Read:**

- **10% is the threshold.** At 5% the heads-up fires over a hundred times a day and its BACKs
  lose a fifth of the risk on average; at 10% there are about 35 POPs a day (28 after the cap),
  about 10 BACKs, and the BACKs are near break-even in both halves (−0.05R to −0.08R), with +5%
  reached by 29–35% and +10% by 16–20%. This is the 10–20% row of "The first pullback after a
  pop" again, from a rule that counts the wait from the POP candle.
- **A BACK follows a little over a quarter of the POPs**, a median 7 candles later, at a median
  1–2% under the POP candle's close. Three POPs in four get no BACK: the run ends under the basis
  first, or it never comes back to the basis within 20 candles.
- **Not an edge.** No row is clearly positive in both halves. After hours is the weakest.
- **How far above the basis the BACK closes sorts them by risk.** A BACK that closes under 2%
  above the basis (3.0 / 2.4 a day) has a stop a median 1.9% away and comes to +0.01R / +0.27R;
  one that closes 5% or more above it (2.0 / 2.8 a day: a big bounce candle, or the MACD turning
  green a few candles after the low) reaches +5% more often (41%) but its stop is a median 7.5–8%
  away and it comes to −0.25R / −0.27R. The message carries it (`sma N … (+x%)`), so the live
  rows can be graded by it.
- The touch is remembered until the bounce, so a BACK could come after the run has already made
  a new high: 9 of 684 BACKs. Not worth a rule.
- The MACD condition: with it off and no limit on the wait (`--macd 0 --wait 0`) there are 11.5
  BACKs a day and the extra ones do about the same (the not-green BACKs: +5% for 23% / 27%). It
  costs little and adds little; it is a switch because the operator reads the MACD.

**Limits:** as above; and a name's first 15 candles on our screen have no basis here, so pops in
them are missed: the counts are a floor. The gainer filter is approximated by the day's change
(10% and over), the alert window by 04:00–20:00.

### Which POPs run: the volume surge and the time of day (2026-11-26, tables 3–6)

The operator, with POPs arriving: "the biggest 5-6 POPs happen after the pre-market open …
[04:00–05:00 New York], or very fewer happen around [08:00] … the rvol for that moment should be
very high … the stocks which are almost without volume, suddenly started popping up. I think we
should focus on only such moves". Their examples, both RAYA on 11-25: the POP at 04:27 off a
flat base with almost no volume ("suitable") and the one at 11:10 at the end of a slow climb on
steady volume ("not").

Measured on the POPs of the rule above (10%): `vol` = the script's reading, the largest volume
among the POP candle and the two candles before it ÷ the average of the 20 candles before those
three (a minute's volume here = the day's volume at its last snapshot less the minute before's).
After the POP candle's close and before a close back under the basis: a high +10% / +20% above
that close, and the share back under the basis within 5 candles.

| the POP's volume reading | a day | +10% | +20% | back under within 5 | a BACK follows |
|---|---:|---:|---:|---:|---:|
| under 2× | 3.9 / 5.7 | 33.8% / 24.7% | 15.3% / 13.5% | 24% / 33% | 20% / 22% |
| 2× – 5× | 10.8 / 12.5 | 30.2% / 28.5% | 14.7% / 12.3% | 18% / 20% | 27% / 30% |
| 5× – 10× | 6.7 / 6.8 | 24.2% / 28.0% | 11.9% / 13.7% | 19% / 28% | 33% / 22% |
| 10× – 30× | 6.9 / 6.2 | 27.5% / 21.8% | 15.2% / 10.4% | 23% / 34% | 32% / 30% |
| 30× and over | 2.9 / 3.0 | 29.3% / 28.0% | 11.2% / 18.3% | 29% / 37% | 24% / 27% |
| 5×+ off under $5K a minute before | 2.0 / 3.7 | 27.2% / 22.6% | 13.6% / 13.0% | 32% / 37% | 32% / 26% |

| the time of the POP (New York) | a day | +10% | +20% | +50% | back under within 5 |
|---|---:|---:|---:|---:|---:|
| 04:00–05:00 | 1.3 / 1.3 | 29.4% / 41.0% | 15.7% / 15.4% | 3.9% / 7.7% | 31% / 21% |
| 05:00–07:00 | 2.8 / 2.8 | 18.6% / 19.5% | 8.0% / 9.2% | 2.7% / 1.1% | 23% / 41% |
| 07:00–08:00 | 2.5 / 2.5 | 19.0% / 30.3% | 5.0% / 13.2% | 0.0% / 1.3% | 32% / 24% |
| 08:00–09:30 | 3.5 / 4.0 | 30.9% / 19.2% | 12.2% / 10.4% | 3.6% / 2.4% | 22% / 38% |
| 09:30–10:30 | 6.6 / 6.4 | 35.5% / 33.7% | 18.9% / 17.1% | 4.9% / 6.0% | 22% / 28% |
| 10:30–16:00 | 11.3 / 14.1 | 30.4% / 27.8% | 16.2% / 15.1% | 4.4% / 2.8% | 18% / 25% |
| 16:00–20:00 | 5.4 / 5.8 | 29.2% / 20.4% | 13.0% / 8.3% | 2.3% / 2.8% | 21% / 25% |

**Read:**

- **In this data the volume surge does not sort the POPs.** Whatever the reading, 22–34% of
  POPs go on to a high +10% above the POP's close and 10–18% to +20%; the loudest ones (30× and
  over) are back under the basis within 5 candles a little more often. The BACKs after them are
  no different either (table 6). A quiet stretch before (under $5K a minute) changes nothing.
  About 30% of these POPs read 10× or more (9–10 a day).
- **Time of day:** the first hour after the open (09:30–10:30) is the best in both halves;
  04:00–05:00 is as good or better on few events (about 1.3 a day here); 05:00–07:00 is the
  worst. Nothing here sets 08:00 apart.
- **What this data cannot see is the case the operator means.** A stock that is flat on no
  volume is not on the Momentum screen, so its first pop is not in these rows: a name needs 15
  candles on our screen for a basis and 20 for a volume average. RAYA at 04:27 is exactly that
  kind. Every POP in these tables is on a name that was already moving. So the tables say the
  surge does not help *among names already on the screen*; they say nothing about pops out of
  nowhere.
- RAYA's "not suitable" POP (11:10) reads 6.2× on TradingView's own bars (5.0× if only the POP
  candle is taken against the 20 before it), which is why the script's minimum is 10× and not 5×.
- **Why three candles.** The first version read the POP candle alone against the 20 candles
  before it. A pop that takes two or three candles to reach the mark then waters its own average
  down: 50 times the base on each of three candles reads 8.5×. The biggest of three candles
  against the 20 before them reads that 50× and still reads a slow climb low (the same on each
  of five candles reads 8.5× again: three candles is how sudden "sudden" has to be).

### How to buy a POP: at the alert's price, or with a buy stop above it? (2026-11-28, `pop_entry_study.py`)

The operator after the first live morning (four paper trades bought at the alert through the TWS
bridge, one winner): "TRUG, TGHL POPs couldn't move, dropped almost at the price where POP fired …
Maybe, we should place them with offset, for example, 3% (or bigger percentage) from the alert
price? Because, if price's intention is going up, we will catch it, if not, we just don't buy it";
then "maybe, +3% is too risky? Maybe, we do 5%?"; then the automation they want: only the POPs
that alert, 04:00–05:00 New York, a buy stop +5%, take-profit +20%, stop −10%, 5 × $400 a day.

    python pop_entry_study.py rows.csv.gz [--valid 5]

Rows re-exported 08-14 → 11-27 (76 days, 40 in sample / 36 out). The POP of v49; the buy stop is
good for 5 candles; a bracket from the entry, whichever side a later candle reaches first (both
in one candle = the stop; the stop taken to fill at its level). **No costs taken off.** Result
per filled trade, in sample / out of sample:

| POPs that alert (volume 10×+) | fills on | +10% / −5%: TP first | average | +20% / −10%: TP first | average |
|---|---:|---:|---:|---:|---:|
| bought at the alert's price | 100% | 27.7% / 23.2% | −0.75% / −1.21% | 19.2% / 15.8% | −2.23% / −3.24% |
| buy stop +1% | 50% / 42% | 30.9% / 32.1% | −0.24% / +0.17% | 23.2% / 20.0% | −0.93% / −2.04% |
| buy stop +2% | 44% / 37% | 34.7% / 32.8% | +0.34% / +0.28% | 26.5% / 23.2% | −0.48% / −1.20% |
| buy stop +3% | 39% / 33% | 37.9% / 36.4% | +0.85% / +0.53% | 29.4% / 24.5% | +0.28% / −0.78% |
| buy stop +5% | 29% / 26% | 33.9% / 38.4% | +0.17% / +0.79% | 29.6% / 33.7% | +0.37% / +1.36% |
| buy stop +8% | 18% / 18% | 41.4% / 40.7% | +1.32% / +1.10% | 30.0% / 32.2% | −0.15% / +0.88% |

Every POP (strong or not) reads the same way a little lower (bought at the alert −0.67% / −1.37%
with +10 / −5; buy stop +3% +0.38% / 0.00%; +5% +0.17% / +0.21%).

The automation's rule played day by day (POPs that alert, buy stop +5%, +20% / −10%, 5 positions
of $400, one per ticker), in dollars:

| | trades | a day | TP first | per trade before costs | after 1% a side | whole period after costs |
|---|---:|---:|---:|---:|---:|---:|
| 04:00–05:00 only (the rule as specified) | 3 / 0 | 0.1 / 0 | 2 of 3 | +$40 / — | +$32 / — | +$96 / — |
| the whole day | 105 / 80 | 2.6 / 2.2 | 28% / 32% | −$0.63 / +$4.33 | −$8.63 / −$3.67 | −$906 / −$294 |
| the whole day, bought at the alert's price | 187 / 160 | 4.7 / 4.4 | 19% / 16% | −$10.21 / −$14.38 | −$18.21 / −$22.38 | −$3,406 / −$3,581 |
| the whole day, buy stop +5%, +10% / −5% | 105 / 80 | 2.6 / 2.2 | 33% / 39% | +$0.38 / +$3.39 | −$7.62 / −$4.61 | −$800 / −$369 |

**Read:**

- **The operator's idea does what they said it would.** A buy stop above the alert fills on a
  quarter to a half of the POPs and leaves out most of the ones that go nowhere: the average per
  trade moves from clearly negative (−0.7% to −3.2%) to about zero or a little above it, in both
  halves. Half of the POPs that fill do so on the very next candle.
- **3% or 5%: no clear winner.** With +10 / −5 they are about the same; with +20 / −10, +5% is the
  better of the two in both halves. 5% fills less often (26–29% of POPs against 33–39%).
- **It is about break-even before costs, and costs are larger than that.** The best rows are
  +0.2% to +1.4% a trade; IBKR's commission on a $400 trade in a sub-$1 stock is near its cap
  (0.5–1% of the trade value a side). After 1% a side the automation's rule loses $4–9 a trade.
  Above about $1 a share the commission is a fraction of that, so the price of the stock matters
  to the result as much as the entry does.
- **More than half of the filled trades stop out in every row** (the median result is the stop).
  +20 / −10 needs one winner in three and gets 29–34%; +10 / −5 needs the same and gets 34–41%.
- **The automation's own hour cannot be judged here.** 04:00–05:00 has 3 qualifying trades in 76
  days of our bars: a name needs 23 candles on our screen for a volume reading, and at that hour
  the pops come from stocks that are not on it yet. The paper run is the measurement; the
  benchmark from the whole day is 28–32% take-profits first, where +20 / −10 needs 37–40% after
  costs.

**The breakout indicator's signal as the entry (tables 12–13, 11-28).** The operator's next
idea, with the public "Significant Breakout Levels (FVG)" indicator on the chart: "entering not
when 5% from our POP candle, but when we get a buy signal (green box) from this indicator right
next to our yellow POP", and then, having watched it in replay ("the BUY signal is moving down
while price is dropping"): "maybe our 5% from POP is better, or wait for the candle with the BUY
signal and enter on its close (if it's a red candle), or … enter with 5% from its close". The
indicator's bullish rule is replicated in the script from its code: a pivot high (10 candles
each side, no older than 50), a green candle that opens under it and closes above it with a body
over half the ATR(14), and the next candle's low above the high of the candle before the break.
The signal is final at that next candle's close; until then the box follows the forming candle's
low, which is what moves in replay. +20% / −10%, every POP, in sample / out of sample:

| | trades | take-profit first | average per trade |
|---|---:|---:|---:|
| POPs with the signal within two candles | 190 / 156 (14% / 12% of POPs) | | |
| …bought at the alert's price | 190 / 156 | 21.6% / 25.6% | −1.83% / −0.29% |
| …bought at the signal candle's close | 190 / 156 | 19.5% / 22.4% | −2.26% / −0.87% |
| …that candle red, bought at its close | 52 / 53 | 21.2% / 18.9% | −1.43% / −1.68% |
| …that candle red, buy stop +5% above its close | 13 / 13 | 4 / 3 of them | −0.21% / +0.62% |
| …buy stop +5% above the alert, placed once the signal is known | 46 / 38 | 37.0% / 26.3% | +1.15% / −0.16% |
| POPs without the signal: buy stop +5% above the alert | 345 / 285 | 26.7% / 24.9% | −0.50% / −1.69% |

- **Buying the signal candle's close loses, red or green**, about as much as buying the alert.
- **The signal does not reliably improve the waiting buy.** Placed after the signal it is +1.15%
  in one half and −0.16% in the other on 46 and 38 trades; a row that looks better (+1.6% / +2.0%)
  uses the signal before it is known and is not a rule that can be traded.
- **It is rare**: one POP in seven or eight has it, about one trade a day over all POPs and one
  every two or three days on the POPs that alert (18 / 12 trades in 76 days).
- A red signal candle with a buy stop above it has 13 trades in each half: no answer.

So the entry stays the buy stop above the alert's price. Not measured: the indicator's levels as
a place for the stop.

**By the stock's relative volume (tables 14–15, 11-28).** The operator: "we need to test
win-rates with the stocks which have high rvol". The rows were exported again with the stock's
own figures (`avg_volume`, `rel_volume`, `rel_vol_5min`, `rel_vol_1min`, `float_m`), and each POP
takes the reading of its candle: day RVol (today's volume so far ÷ the average day), Finviz's
relative volume, and the dashboard's RVol 5m and RVol 1m (in %, the highest inside the candle).
Four groups of equal size; buy stop +5%, +20% / −10%; take-profit first and the average per
trade, in sample / out of sample:

| every POP, by RVol 5m | trades | take-profit first | average |
|---|---:|---:|---:|
| under 2,417% | 74 / 73 | 18.9% / 20.5% | −3.16% / −2.40% |
| 2,417% – 7,282% | 106 / 78 | 23.6% / 21.8% | −1.34% / −2.19% |
| 7,282% – 25,437% | 108 / 100 | 32.4% / 29.0% | +1.34% / −0.66% |
| 25,437% and over | 110 / 78 | 33.6% / 32.1% | +0.90% / +0.08% |

| the POPs that alert (volume 10×+), by RVol 1m | trades | take-profit first | average |
|---|---:|---:|---:|
| under 4,503% | 20 / 20 | 10.0% / 35.0% | −5.12% / +2.43% |
| 4,503% – 11,745% | 27 / 24 | 22.2% / 12.5% | −1.67% / −4.39% |
| 11,745% – 37,491% | 25 / 24 | 36.0% / 37.5% | +2.53% / +2.22% |
| 37,491% and over | 42 / 18 | 38.1% / 55.6% | +2.53% / +6.67% |
| **the upper two together (11,745% and over)** | 67 / 42 | 37% / 45% | +2.5% / +4.1% |
| the lower two together | 47 / 44 | 17% / 23% | −3.1% / −1.3% |

- **The stock's RVol does sort the POPs, where the POP candle's own volume reading did not.** By
  RVol 5m and RVol 1m the take-profit rate climbs from about 20% in the lowest group to 32–34% in
  the highest, in both halves; RVol 5m of the yellow POPs reads the same way (top group 39.5% /
  50.0%). Day RVol and Finviz's figure climb in one half and not in the other. Float sorts nothing.
- **Yellow POPs on a stock whose RVol 1m is about 12,000% or more are the first group here that
  is positive in both halves** with the buy stop: 37% / 45% take-profits first, +2.5% / +4.1% a
  trade before costs, on 67 and 42 trades (about 1.4 a day). The same POPs under that RVol lose.
- **Caution:** these are small groups cut several ways, the cut points come from the same data,
  and the out-of-sample top cell is 18 trades. It is the best lead so far, not a result.
- The dashboard's RVol exists only for names on the Momentum screen (it is the poller's, from
  Finviz volume). For it to be a condition on a POP out of a stock not yet on the screen, the
  script would have to carry its own (as `rvol.pine` computes it) in the POP message.

**Limits:** as above (1m bars from ~20-second snapshots, names already on the screen); a stop
fills at its level here, which a fast drop in thin pre-market trading will not give; the order
of events inside a candle is unknown (taken against the trade); the indicator is replicated
from its source, and its pivot rule on equal highs may differ a little from TradingView's.

**Built as script v49** (`docs/vwap-setup.md` §22.8): a POP under 10× is weak (gray, stored, not
announced) and so is its BACK; every POP and BACK carries the reading. TradingView sees every
candle of every watchlist name, so the stored rows will hold the pops this data lacks, and can
be graded by `vol_x` and by the hour. A proper measurement needs 1m bars with pre-market volume
for names before they reach the screen (IBKR's history through TWS would do).

### Which exit for a POP bought with the waiting buy, and a price floor? (2026-11-28, `pop_exit_study.py`)

The operator, the day the automation was built (buy stop +5%, take-profit +20%, stop −10%): "not
20% but maybe we do some calculations? … price can move up to 10-15% but still end up with -10%
stop-loss … and also, we can miss such great moves by taking only 20% and ignore the rest"; and
"regarding the price range, maybe we ignore below $0.5?".

```bash
python pop_exit_study.py rows.csv.gz [--off 5] [--sl 10] [--slip 1] [--cut 2026-10-09]
```

**The trades:** the automation's own, over the whole day: 726 yellow POPs in 76 days; the buy stop
+5% (limit +1%) filled on the first of a ticker's day for **170 trades** (97 in sample, 73 out).
Each lasts until its rule ends it or the name's bars end. A stop fills 1% under its level; "net"
takes off IBKR's fixed commission on $400.

**How far they go** (only the −10% stop standing; in / out of sample):

| highest gain reached | share of trades | of those, stopped out after |
|---|---|---|
| under +10% | 51% / 51% | 94% / 87% |
| +10% to +20% | 13% / 16% | 92% / 100% |
| +20% to +50% | 22% / 16% | 76% / 75% |
| +50% and more | 14% / 16% | 43% / 42% |

Both things the operator saw are there: about one trade in seven gets to +10–20% and then comes
back to the stop, and one in four goes past +30% (one in seven past +50%, one in thirteen past
+100%), which a +20% target cuts off.

**The rules** (average per trade before commission, in / out of sample; "worst order" = the
same with a candle's high taken before its low wherever a stop moved, the lower bound of what
1m candles can say):

| rule | avg | worst order | win | without its 5 best trades |
|---|---|---|---|---|
| take-profit +5 / +10 / +15% | −0.2 / −0.9, −0.5 / −0.4, +0.0 / −0.8 | same | 69–38% | |
| **take-profit +20% (as built)** | **+0.48% / −0.62%** | same | 40% / 33% | −0.6% |
| take-profit +30 / +50 / +100% | −0.7 / −0.0, −0.8 / +0.1, −0.6 / +0.7 | same | 30–15% | −2.0% (+50%) |
| +20%, stop to the entry at +5% | +1.02% / +1.19% | +0.68% / +0.69% | 28% / 30% | +0.5% |
| +20%, stop to the entry at +10% | +0.18% / +0.77% | +0.18% / +0.51% | 33% / 33% | |
| +20%, stop to +5% at +10% | +0.38% / +0.73% | | 51% / 45% | |
| no target, trail 10% | +5.20% / +9.64% | +1.29% / +1.16% | 36% / 34% | +1.5% |
| no target, trail 15% | +3.16% / +8.99% | +0.05% / +6.11% | 34% / 30% | +0.1% |
| no target, trail 20% | +2.54% / +4.90% | +0.04% / +2.15% | 31% / 23% | −1.3% |
| no target, trail 25% | +1.37% / +3.43% | −1.17% / +2.96% | 26% / 23% | −2.4% |
| out under the basis, once +10% | +1.40% / +6.88% | | 38% / 38% | −1.0% |
| half at +10%, rest trails 15%, stop to entry | +1.53% / +4.45% | −0.03% / +2.99% | 53% / 48% | −0.2% |
| half at +20%, rest trails 20%, stop to entry | +1.50% / +2.09% | +0.26% / +0.71% | 40% / 33% | −1.0% |

- **Where a fixed target sits hardly matters.** +5% to +100%: all within a point of zero before
  commission, both halves. Tuning the 20 is not the answer.
- **Moving the stop to the entry** takes the sting out of the +10–15%-then-stopped trades and
  costs some of the +20% ones: half a point to a point better, about break-even after commission.
- **Letting it run is the only family clearly above zero in both halves, and it is a few trades.**
  With a 20% trail the whole period's +$2,418 (on $400 a trade) is less than what its five best
  trades made (+$3,241): JAGX +232%, PARA +183%, PLAG +140%, OMH +129%, SNYR +126%. Without them
  it loses. That is what a trailing exit is: most trades lose a little more than before (the
  median is the stop), and the rule lives on the 3% that run.
- **The tight trail's numbers are the candles'.** A 10% trail reads +5.2% / +9.6% in the careful
  order and +1.3% / +1.2% in the worst one: inside a one-minute candle of a stock like these, a
  10% swing is ordinary, and our bars (three prices a minute) cannot see it. 20–25% is far enough
  from that to mean something: between about zero and +2.5% in one half, +2% and +5% in the other.

**The price floor** (the fixed +20% rule; all 170 trades):

| price paid | trades | commission on $400 | avg | net |
|---|---|---|---|---|
| under $0.25 | 4 | 2.00% | −4.05% | −6.05% |
| $0.25 – $0.50 | 15 | 2.00% | −9.03% | −11.03% |
| $0.50 – $1 | 29 | 1.39% | +7.00% | +5.60% |
| $1 – $2 | 34 | 0.76% | −2.56% | −3.32% |
| $2 – $5 | 53 | 0.50% | −0.39% | −0.89% |
| $5 and over | 35 | 0.50% | +1.64% | +1.14% |

Under $0.50: 8 / 11 trades, −7.5% / −8.4% a trade before a 2% commission. With the alert's price
at $0.50 and over (how the floor asks): 89 / 61 trades, +1.19% / +0.96% (net +0.5% / +0.2%). Few trades, but the same in both halves, and the
commission alone is four times what it is above $2. With the floor on, the other rules read:
+20% with the stop to the entry at +5%: +1.2% / +1.9%; trail 20%: +2.3% / +7.9% (worst order +0.2% /
+4.6%); half at +20% and the rest trailing 20%: +1.7% / +4.4% (worst order +0.7% / +2.7%).

**By the stock's RVol** (the dashboard's RVol 1m at the POP, 11,745% and over; 59 / 34 trades):
+20% as built +3.2% / +3.6%; trail 20% +7.5% / +8.9%; out under the basis +5.8% / +14.7%. Under it
(37 / 39 trades) every rule loses or is flat. The earlier lead holds under every exit.

**Limits:** 170 trades, and everything above zero rests on about ten of them; names that were
already on the Momentum screen, all day (its own hour, 04:00–05:00 New York, has 2 of the 170);
1m candles from ~20-second snapshots, so a moving stop's result is a range (careful to worst
order), not a number; a stop taken to fill 1% under its level, which a halt or a gap will not
give; no spread.

**The operator's choice: "I would prefer 1 and 2"** (the stop to the entry once the trade is up,
and half sold at +20% with the other half trailing 20%). Measured together, alerts at $0.50 and
over (89 / 61 trades), careful order and (worst order):

| the stop goes to the entry at | avg | worst order | trades that lost 5% or more |
|---|---|---|---|
| (as built: +20% on all, nothing moved) | +1.19% / +0.96% | same | 57% |
| +5% | +1.87% / +5.71% | +0.80% / +3.57% | 35% |
| +7.5% | +1.15% / +5.54% | +0.13% / +3.73% | 42% |
| **+10%** | **+1.91% / +5.43%** | **+0.89% / +3.61%** | 45% |
| +15% | +1.68% / +4.69% | +0.65% / +3.04% | 52% |
| only at +20% (option 2 alone) | +1.71% / +4.38% | +0.69% / +2.73% | 57% |
| +10%, the rest trailing 15% / 25% | +2.09% / +7.27%, +1.74% / +4.33% | +1.02% / +5.34%, +0.67% / +3.87% | 45% |

The two together read at least as well as either alone in both halves and both orders. Where
the stop moves (+5% to +15%) is inside the noise (+7.5% is the lowest in one half); +10% is the
operator's own figure for the trades that hurt, and far enough from the fill that an ordinary
minute does not reach it and come back. A 15% trail reads a little better than 20% and is the
kind of number 1m candles flatter. It is still a few trades: +3.3% a trade over both halves, +0.3%
without the best five.

**Built from it:** the floor (`auto.minPrice`, 0.5 by default) and the exit (`auto.takeProfitPortion`
0.5, `auto.stopToEntryAtPct` 10, `auto.trailPct` 20), in the bridge.

## pop_grade_study.py: which stocks? The Momentum grade, and the hour (2026-11-29)

The operator: "I think we need to improve our backtesting/measurement, with choosing the suitable
stocks (maybe A and A+ stocks), not every momentum ones". Every POP study above took every name on
the Momentum screen. This one gives each yellow POP the grade its stock showed on the dashboard
at the alert (`screener_results.grade`, stored since 2026-10-01, exported by `export-grades.sql`
and joined to the rows by ticker and time) and asks whether the better grades are the better
trades.

    python pop_grade_study.py rows.csv.gz grades.csv.gz
    python pop_grade_study.py rows.csv.gz - --cut 2026-10-09      # the hour table over every day, no grades

42 days (10-01 → 11-27), 317 yellow POPs priced $0.50 and over, 74 trades of the automation's
kind (buy stop +5%, one trade per ticker a day). "TP first" is the plain bracket, +20% / −10%;
"as built" is the operator's exit of 11-28.

**A yellow POP is an A stock already.** Of all graded Momentum rows 11% are A+, A or A−. Of the
yellow POPs 77% are, and 94% are B+ or better: the pop itself lifts the grade (acceleration and a
volume burst are two of its nine parts; on 65% of the POPs the grade was higher at the alert than
three candles before). So the grade leaves little to cut away: B and lower is 19 POPs, 4 trades.

**The letter at the alert does not sort them.**

| buys only | trades | TP first | plain avg | as built avg | median | as built without its best 3 |
|---|---:|---:|---:|---:|---:|---:|
| every yellow POP | 74 | 35% | +0.10% | +4.77% | −2.7% | +1.36% |
| A+ | 16 | 50% | +4.44% | +8.74% | +4.0% | −0.58% |
| A | 23 | 26% | −2.71% | +3.98% | −10.9% | −5.71% |
| A− | 18 | 39% | +1.44% | +0.21% | −2.5% | −4.31% |
| B+ | 17 | 29% | −1.40% | +6.70% | −3.2% | −4.29% |
| A+ and A | 39 | 36% | +0.22% | +5.93% | −2.3% | +0.19% |
| A+, A and A− | 56 | 38% | +0.84% | +4.42% | −2.1% | +0.44% |

"A and A+" keeps half the trades and reads like all of them. A+ alone reads better, in both
halves of the days (38% / 62% take-profits first on 8 trades each), but it is 16 trades, and 12 of
them are between 07:00 and 11:00 New York: the time of day is one of the grade's parts. Inside
those hours the letters do not sort (A+ 58%, A 30%, A− 50%, B+ and lower 50%, on 12 / 10 / 8 / 8
trades), and outside them A+ is 1 of 4. The grade three candles before the pop has no order at
all (A 47%, A− 20%, B+ 53%, B 31%).

**The hour of the alert sorts them more than the grade does.** Over every day of the export (76
days, 150 trades at $0.50 and over; first half before 10-09 / second half from it):

| alert at (New York) | trades | TP first | plain avg | as built avg | TP first by half | plain avg by half |
|---|---:|---:|---:|---:|---|---|
| 04:00–05:00 | 2 | 2 of 2 | | | | |
| 05:00–07:00 | 6 | 0% | −11.74% | −8.36% | 0 of 2 / 0 of 4 | |
| 07:00–09:30 | 33 | 36% | +0.14% | +4.92% | 29% / 50% | −2.67% / +5.05% |
| **09:30–11:00** | 51 | **49%** | **+3.96%** | +6.25% | **48% / 50%** | **+3.68% / +4.46%** |
| 11:00–16:00 | 39 | 33% | +0.34% | +2.62% | 33% / 33% | +1.23% / −0.42% |
| 16:00–20:00 | 19 | 26% | −1.32% | −3.18% | 31% / 17% | −0.01% / −4.16% |

The first hour and a half of the regular session is the one stretch that reads the same in both
halves, and well above the 37–40% of take-profits the bracket needs after costs. 07:00–09:30 is
good in the later half and bad in the earlier one. The hours were not tuned: they are the
buckets of `pop_exit_study.py` table 8 with the pre-market split at 07:00, and the grade's own
fit (August, another label) gave 09:30–11:00 its most points for the time of day.

**Limits.** 74 trades with a grade, 150 in all; the hours are cut from the same data they are
read on; names already on the Momentum screen only. A stock that is not on the screen has no
grade, and on the first live morning 10 of 12 strong POPs were such stocks, so the grade cannot
be the automation's condition for the POPs of its own hour (04:00–05:00, 2 trades in these
bars). Commission in "net" is on $200 a trade since the operator's change of 11-29: it averages
1.25% of the trade on these 74, where $400 a trade (`--amount 400`) is 0.82%, because each order
costs at least $1 and the half exit makes three of them.

By the grade's score in four equal groups (18 to 20 trades each, lowest first) take-profits come
first on 17% / 39% / 33% / 50%: the lowest quarter is the worst, the rest is not in order.

**Not built.** Nothing in the automation reads the grade. If a second range is added, the data
points at 09:30–11:00 New York rather than at the pre-market; the operator's to decide.

## signal_hours_study.py: POP, BACK or PULLBACK, and with which conditions? (2026-11-29)

The operator, shown the 49% of the opening hour: "what can we do to increase 49% win-rate? Maybe,
add more conditions, or choose another signal, such as BK, or Pullback, instead of POP?" (BK is
the chart label of BACK.) One script runs the three signals on the same bars under the same test,
by the hour, then cuts the yellow POP's trades by eleven things known at the alert.

    python signal_hours_study.py rows.csv.gz vwap.csv.gz      # vwap.csv.gz from export-vwap.sql

76 days, alerts at $0.50 and over on a stock up 10%+: 619 yellow POPs, 605 BACKs, the session
line's PULLBACKs from `pinesim.PullbackLine`. One trade per ticker a day inside the hours. "TP
first" = +20% before −10%.

**The signal: the POP with its waiting buy stays the best of the three, in every stretch of the
day.** TP first, average per trade (trades):

| | all day | 07:00–09:30 | 09:30–11:00 | 11:00–16:00 |
|---|---|---|---|---|
| POP yellow, buy stop +5% | 38%, +1.1% (150) | 36%, +0.1% (33) | **49%, +4.0% (51)** | 33%, +0.2% (42) |
| POP yellow, at the alert's price | 22%, −3.5% (486) | 22%, −4.6% (124) | 31%, −1.2% (166) | 23%, −2.5% (144) |
| BACK, at its price | 23%, −2.4% (477) | 25%, −3.0% (81) | 24%, −2.0% (141) | 27%, −0.4% (175) |
| BACK, buy stop +5% | 23%, −2.8% (150) | 8%, −9.0% (24) | 29%, −1.8% (42) | 27%, −0.5% (59) |
| PULLBACK, at its price | 23%, −1.4% (702) | 28%, −2.3% (136) | 24%, −2.9% (189) | 25%, +0.3% (250) |
| PULLBACK, buy stop +5% | 27%, −0.8% (253) | 42%, +1.7% (43) | 28%, −2.2% (64) | 27%, +0.8% (90) |

With stops of their own they lose too: BACK with the alert's stop (a median 3.6% under the entry)
and a target twice as far reaches the target first on 30% (33% is break-even), −0.45 R a trade,
−0.52 R in the opening hour; PULLBACK with a +10% target and out at a close under the line
reaches +10% first on 29%, −0.6% a trade, −1.5% in the opening hour. The one cell that reads
well, PULLBACK with the buy stop before the open, is 43 trades in a table of sixty cells. What
lifts the POP is its entry: the same POPs bought at the alert's price are 31% in the opening hour.

**The conditions: two of eleven sort the trades the same way in both halves and in both samples**
(the yellow POPs, 150 trades; every POP gray ones included, 385 trades). Each was cut at round
numbers fixed before looking.

| yellow POPs, buy stop +5%, +20% / −10% | all day | by half | 09:30–11:00 |
|---|---|---|---|
| every one | 38%, +1.1% (150) | 38% / 38% | 49%, +4.0% (51) |
| the stock's RVol 1m at the alert 12,000% and over | **49%, +4.4% (81)** | 51% / 47% | 55%, +6.0% (38) |
| …under it | 24%, −3.1% (72) | 21% / 26% | 31%, −2.0% (13) |
| the pop 12% and more above its basis (`ran`) | 45%, +3.1% (92) | 43% / 46% | 53%, +5.2% (36) |
| …10% to 12% | 29%, −1.7% (62) | 32% / 24% | 44%, +2.2% (16) |
| both | **52%, +5.1% (56)** | 50% / 55% | 59%, +7.1% (29) |
| …the rest | 29%, −1.6% (97) | 31% / 26% | 36%, −0.1% (22) |

The RVol is the dashboard's `rel_vol_1min` (the highest inside the POP candle), the reading
`pop_entry_study.py` tables 14–15 found. It carries most of what the hour showed: RVol 12,000%
and over is 49% over the whole day, the same as every yellow POP of the opening hour, on 81
trades in place of 51 (and about 44% on its 43 trades outside that hour). Over every POP, gray
ones included, the same two cuts read 37% against 17–22%, and 38% against 23%.

Also consistent, on few trades: under $100,000 traded in the POP's three candles is bad (18% of
17 yellow, 11% of 27 of every colour); alerts under $1 read better (53% of 32; 38% of 100), where
the commission and the spread weigh most. Not consistent, so read as noise: float, the day's
gain, how long on our screen, the distance from the day's high, how far above the session VWAP,
which POP of the day (it sorts the yellow ones and not the rest), and the POP's own volume
reading (20× to 50× the best, both ends worse).

**Limits.** Every number here is read on the data it was found on: eleven conditions, two
samples, six stretches of hours. Two halves agreeing is the only guard, and 29 to 81 trades is
what stands behind the best lines. A win rate in the mid-50s is the most these bars suggest, not
a promise. The paper run is the test.

**What the automation would need.** `ran` is in every POP message (`ran_pct`), so the bridge can
read it today. The dashboard's RVol exists only for a name on the Momentum screen and is not in
the feed's `setup` object; the script's own RVol (`rvol1`, v50, `tv_rv1`) is on another scale and
has no rows yet, so a threshold on it has to be read off the first weeks of v50 rows
(`tv_rv1` against `rv1` on the same alerts). Nothing built.

(Built later the same day at the operator's word: `auto.minRanPct` and `auto.minRvol1` in the
bridge, and the feed's copy of `setup` carrying the dashboard's `rv1`. `--rv last`, the RVol as
the server holds it when the alert arrives, reads the same as the candle's highest.)

## pop_band_study.py: the next green candle and the Bollinger upper line (2026-11-29)

The operator, with 1m charts of DCX, MNDR, WETO, RETO and UFG that carry the upper line of
BB(20, 2): after a yellow POP watch two candles at most; buy at the close of the first when it is
green, or of the second when the first was red and the second is green and closes above the
line, otherwise no trade; out when a red candle closes under the line, or inside a candle once
the price is 10% under the line.

    python pop_band_study.py rows.csv.gz --candles data/yahoo1m [--list DCX,RETO]

**The rule cannot be read off our snapshot candles, so it was read off true ones.** It turns on
the colour of single candles and on their close against a line that moves every minute; our
candles open at the minute's first ~20-second snapshot and close at its last. On the same 142
POPs the two kinds of candle agree on trade-or-no-trade for 79%, and the rule as asked averages
−1.8% a trade on ours and +1.8% on Yahoo's 1m candles. So the numbers below are from Yahoo's
candles (extended hours included; they reach back 30 days): the yellow POPs our bars found from
11-02 to 11-27, 19 days, 142 POPs. On the operator's own examples the true candles give what the
charts show: DCX 11-27 bought 0.665 and out +67% seven minutes later, RETO 11-27 bought 6.15 and
out +16.9% after eight, UFG 11-27 no trade (two red candles, then a green one under the line).
The fetched candles are kept in `data/yahoo1m/` (git-ignored; Yahoo drops them after 30 days).

**The four combinations** (true candles, one trade per ticker a day, before costs):

| entry, exit | trades | end above the entry | avg | median | without its best 3 | first / second half |
|---|---:|---:|---:|---:|---:|---|
| the two candles, the band (as asked) | 58 | 28% | +1.8% | −1.8% | −1.8% | +1.0% / +2.6% |
| the two candles, the automation's exit | 58 | 24% | +2.7% | −2.7% | −2.0% | +6.4% / −1.0% |
| buy stop +5%, the band | 53 | 49% | +3.9% | −0.8% | +0.5% | +4.7% / +3.2% |
| buy stop +5%, the automation's exit (now) | 53 | 34% | +4.2% | −1.0% | −0.7% | +9.7% / −0.7% |

- **As asked** it trades on 47% of the yellow POPs (the first candle green on 37%, the second
  taken on 11%) and is out almost at once: 27 of 58 trades last one minute, 47 last three or
  fewer, 93% end at a red close under the line, at a median −1.7%. Its profit is three trades of
  +50% and more; without them it loses 1.8% a trade. With half a percent of spread for each of
  its two market orders and the commission on $200 it is −0.3% a trade.
- **The entry is the weak half.** The same band exit behind the automation's waiting buy ends
  above the entry on 49% in place of 28%.
- **The exit is the interesting half.** Behind the waiting buy it is the one combination that is
  positive in both halves and still positive without its best three trades, where the exit as
  built makes more on average but all of it in a few trades and one half. It gives up the long
  runs (a median two minutes held) for many small results.

**A second thing the true candles show: the waiting buy is filled by spikes our candles never
saw.** A true candle's high holds every print of the minute; ours is the highest of three
snapshots. On the same 142 POPs the buy stop +5% fills on 59 with true candles and on 37 with
ours. The 24 that only the true candles show: the candle that filled them closed under the fill
price on 16, and they average −1.4% as built (median −8.1%) with take-profits first on 29%,
against +7.2% and 37% for the 35 filled on both. So every figure of the waiting buy in the
studies above (they are all on snapshot candles) is too good by about that much: over these 19
days take-profits come first on 34% of the true fills, not on the 37–43% our candles give for the
same POPs. The two conditions still sort on true candles (19 trades: 58% end above the entry
against 34% of all), on a sample too small to lean on.

**A lower take-profit behind the waiting buy** (table 9; the operator: "if we keep waiting buy
+5% + current exit and lower TP percentage? 10% maybe, or 15%"). True candles, 19 days, 53
trades / our candles, 76 days, 150 trades (the second too good on fills, as above):

| exit behind the buy stop +5% | end above the entry | avg | median | after costs |
|---|---|---|---|---|
| as built, half at +10%, the rest trailing 20% | 51% / 53% | +3.5% / +2.8% | +2.5% / +3.2% | +2.2% / +1.4% |
| as built, half at +15% | 40% / 43% | +3.9% / +3.1% | −1.0% / −1.0% | +2.6% / +1.8% |
| as built, half at +20% (now) | 34% / 36% | +4.2% / +3.3% | −1.0% / −1.3% | +3.0% / +2.1% |
| as built, half at +30% | 25% / 27% | +4.3% / +3.5% | −1.0% / −2.1% | +3.1% / +2.3% |
| all the shares at +10%, stop −10% | 51% / 54% | −0.1% / +0.1% | | −1.2% / −0.9% |
| all the shares at +20%, stop −10% | 36% / 41% | +0.2% / +1.1% | | −0.9% / +0.0% |
| the band exit (true candles only) | 49% | +3.9% | −0.8% | +2.4% |

Where the half is sold moves the share of trades that end in profit a great deal (a quarter at
+30%, a half at +10%) and the average hardly at all (about 0.7 of a point between +10% and
+20%, in both samples): the money is the trailing half's either way. Selling everything at a
lower target is what loses it. Half at +10% keeps the dependence on a few trades and on one half
of the days that the exit as built has; the band exit is the one that does not.

The operator took it: `auto.takeProfitPct` is 10 in their file since 2026-11-29.

**The stop** (table 10; the operator, next: "what if we do stop 5%, not 10%?"). The exit as set
that day (half at +10%, the stop to the entry at +10%, the rest trailing 20%), true candles /
our candles:

| stop | end above the entry | avg | median | stopped out |
|---|---|---|---|---|
| −3% | 36% / 33% | +3.2% / +2.0% | −4.0% / −4.0% | 64% / 67% |
| −5% | 38% / 38% | +3.6% / +2.5% | −5.9% / −5.9% | 62% / 61% |
| −7.5% | 43% / 48% | +3.6% / +2.8% | −8.4% / −2.9% | 55% / 49% |
| −10% (set) | 51% / 53% | +3.5% / +2.8% | +2.5% / +3.2% | 43% / 43% |
| −15% | 55% / 60% | +3.8% / +2.3% | +4.5% / +4.3% | 32% / 36% |

The average is the same from −5% to −10% in both samples; what changes is how the trades end. A
stop 5% under a fill that is 5% above the alert stands at the alert's own price, so the stock
has only to come back to where the POP fired: six trades in ten are stopped out. Trade by trade
against the 10% stop: the trades both stop lose about five points less each (23 of 53 / 65 of
150), and the trades only the 5% stop takes out (10 / 26) went on, with the 10% stop, to +5.5% /
+7.3% on average, 7 of 10 and 23 of 26 of them ending in profit. The two cancel. On the candle
that fills the buy only its close is asked (the order of its high and low is not known), which
flatters a tight stop a little. Left at 10%.

**"what if +15% and -15%?"** (table 11). Half at +15% with a stop −15%, the rest of the exit as
built: 45% / 46% end above the entry, +4.2% / +2.5% a trade, median −1.0% in both, 32% / 36%
stopped out; against the pair as set (+10% / −10%): 51% / 53%, +3.5% / +2.8%, median +2.5% /
+3.2%, 43% stopped out. The average is higher in one sample and lower in the other, fewer trades
end in profit, and a stopped trade costs about 16% in place of 11%. The same pair for all the
shares, nothing trailing, loses (47% / 49%, −0.5% a trade). Left as set.

**The waiting buy further above the alert** (table 12; the operator: "what if we raise our 5%,
maybe to 7%-8%?"). The exit as set, true candles (19 days, 142 replica POPs) / our candles (76
days, 619):

| buy stop | fills | trades | end above the entry | avg |
|---|---|---|---|---|
| +5% (set) | 42% / 25% | 53 / 150 | 51% / 53% | +3.5% / +2.8% |
| +6% | 37% / 22% | 46 / 133 | 52% / 54% | +2.9% / +3.7% |
| +7% | 32% / 21% | 40 / 125 | 50% / 52% | +5.0% / +2.3% |
| +8% | 28% / 16% | 36 / 98 | 53% / 55% | +4.8% / +2.6% |
| +10% | 25% / 14% | 32 / 83 | 53% / 54% | +4.9% / +0.6% |

The share that ends in profit does not move (50% to 55% at every offset, both samples); the
average goes up in one sample and down in the other; what a higher trigger does for certain is
take fewer trades. Left at 5%.

**Limits.** Nineteen days, 53 to 58 trades, three of them carrying the averages; one source of
candles; POPs our bars found (a name must be 23 candles on the Momentum screen first). Nothing
built from it.

## pop_live_study.py: the rule on the real alerts (2026-11-29), and what the replica is

The operator looked up two of the trades above on TradingView (SCAG 11-23, PDC 11-27): "in TV,
these are not yellow POPs". Every study above finds its POPs with a replica of the script on our
own candles. This one takes the alerts TradingView sent (`export-pops.sql`: `tier_events`, stage
`pop`, with the script's own `weak`, `ran_pct`, `vol_x` and the dashboard's `on_screen` / `rv1`)
and plays the rule as set on Yahoo's 1m candles.

    python pop_live_study.py pops_live.csv --candles data/yahoo1m [--rows rows.csv.gz]

**What the replica is** (table 5; 2026-11-27, the one session the script has sent POPs on: 327
alerts, 80 yellow, 247 gray):

- Of the 80 real yellow alerts, 51 were on a stock our bars did not have at that minute (50 of
  the 80 were off the Momentum list). Of the 29 our bars had, the replica has a yellow POP within
  three minutes for 11, a gray one for 1, none for 17 (it needs 23 candles of the stock on our
  screen first, and reads volume from Finviz's day total).
- The replica's own yellow POPs that day: 16. A real yellow alert within three minutes for 11,
  a real gray one for 4, none for 1.

So a replica POP is usually a real one (11 of 16), but the replica sees one real yellow POP in
seven, and only on stocks that had been on the Momentum screen for twenty minutes or more.
**Every study above describes that slice, not the script's alerts**: the direction of a finding
may carry over, its numbers do not, and none of them says anything about the POPs of stocks off
the list, which are most of the real ones.

**The rule as set on the real alerts**, one session (11-27, a half day): 50 yellow alerts priced
$0.50 and over gave 15 trades all day, 8 ending in profit, −1.1% a trade (median +3.8%); inside
the automation's two ranges 21 alerts gave 6 trades, 1 ending in profit, −7.2%; as the automation
is set (ranges and both conditions) 12 alerts gave 5 trades, 1 ending in profit. Of the 80 yellow
alerts 29 were priced under $0.50, 23 had a pop under 12%, and 23 of the 30 on the list had a
list RVol 1m under 12,000%. One session says nothing about the rule; it is the first of the
days that will. The buy stop at other offsets on those alerts: no order either (−1.1% at +5%,
+0.5% at +6%, −1.1% at +7%, −0.1% at +8%, on 11 to 15 trades).

**Two faults the operator found by looking the six in-range trades up on their charts** (the
same evening; both scripts corrected, the figures in this section are from before):

1. **The minute the buy fills.** The studies asked only that candle's close. But a buy stop
   fills while the candle is on its way up, so the candle's high comes at or after the fill:
   BBCI was bought at 2.856 in a candle that went on to 3.29, which sells the half at +10% and
   takes the stop to the entry, +4.5% where the study said −10.9%. `built_trace` / `play` now
   count the fill candle's high (and still ask only its close against the stop, its low being
   possibly from before the fill). With it the rule as set reads, on the replica's POPs and
   Yahoo's candles (19 days), 57% of trades ending in profit and +4.4% a trade (it was 51% and
   +3.5%); every table of `pop_band_study.py` moves the same way by a few points, none changes
   its order.
2. **Yahoo's pre-market candles carry prints TradingView does not show.** BNAI's "fill" at
   9.23 was a high that is not on the operator's chart (the stock never passed 8.92): no trade.
   MNDR's 14:08 low under 0.91 is not there either. A fill or a stop read off Yahoo before the
   open cannot be trusted. TradingView's own candles (the MCP's `get-ohlcv`) are regular
   session only: they confirm POM (the +5% trigger 3.591 touched at 3.60, stopped the minute
   after), BBCI, XLAB and VEEA (both bought, neither the stop nor +10% reached by the close).
   So the 09:30–11:00 range can be checked against TradingView's candles; the 04:00–05:00 range
   has no trustworthy candles here, and the paper run's own fills are its measure.

The day again, inside the ranges, with both corrected: five trades at +5% (MNDR −10.9%, POM
−10.9%, BBCI +4.5%, XLAB about −3% and VEEA about +4% still open at the close), −3.3% a trade.

**The buy stop's offset again** (the operator, on those charts: MNDR and POM "+8% could save
us"). That day, inside the ranges: at +8% three trades, all in profit (MNDR bought 0.906 two
candles later, +4.5%; BBCI +4.5%; VEEA about +1% open); POM, XLAB and BNAI not bought. A +5%
trigger is within reach of the next candle's wick; +7% to +8% asks for a second push. Over the
replica's POPs on Yahoo's candles (19 days, corrected): the share ending in profit is the same at
every offset (57% at +5%, 58% at +7% and +8%), the average +4.4% / +6.2% / +5.6%, the trades 53
/ 40 / 36. On all the real alerts of 11-27: 15 trades, 67% and +0.9% at +5%; 11 trades, 73% and
+1.3% at +8%. A lean toward 7–8% everywhere, proof nowhere; fewer trades for certain.

**The stop to the entry sooner** (table 13 of `pop_band_study.py`; `pop_live_study.py --off 7
--half 15 --lock 5`). The operator: "lets measure with +7% enter, 15% TP, and -10% STP … too
often price is going up to 6-9% and drops down to our STP leaving us with -10% loss, I think -10%
STP should be applied only if price couldn't reach 5%, and between 6 and 9% we should be closed
on 0%". That is `auto.stopToEntryAtPct` 5 in place of 10. Buy stop +7%, the other half trailing
20%; the replica's POPs on Yahoo's candles (19 days, 40 trades) / on our candles (76 days, 125
trades) / the real alerts of 11-27, all day (13 trades):

| half at, to the entry at | end in profit | avg | lost the full −10% | out at the entry |
|---|---|---|---|---|
| +15%, +5% (as asked) | 38% / 34% / 31% | +4.9% / +1.8% / +0.1% | 20% / 34% / 15% | 40% / 30% / 54% |
| +15%, +10% | 45% / 39% / 46% | +6.6% / +2.3% / +0.2% | 38% / 43% / 31% | 12% / 14% / |
| +10%, +5% | 50% / 43% / 46% | +4.7% / +1.7% / +0.2% | 20% / 34% / 15% | 28% / 21% / |
| +10%, +10% | 58% / 52% / 62% | +6.2% / +2.3% / +0.1% | 38% / 43% / 31% | 0% / 1% / |

The move at +5% does what was asked of it: the trades that lose the full 10% fall from about
four in ten to two or three in ten. What they become is trades out at the entry (about −1% with
the slippage), and a part of those would have gone on to the take-profit: fewer trades end in
profit, and the average is lower in both replica samples and the same on the one real day. A
+15% take-profit in place of +10% takes the trades that end in profit down again and leaves the
average where it was. So it is a choice of shape (fewer full losses, more scratches, fewer
winners), not of money, on what there is to measure.

**After hours** (table 14 of `pop_band_study.py`; the operator asked about ranges at 16:00–17:00
and 18:00–18:30 New York). The rule as set by then (buy stop +7%, half at +10%, to the entry at
+10%), the replica's POPs: in all of 16:00–20:00 over 76 days 80 yellow POPs and 13 trades, 7 of
them ending in profit, −0.7% a trade (16:00–17:00: 15 POPs, 1 trade; 18:00–18:30: 18 POPs, 3
trades); on Yahoo's candles over 19 days 10 POPs and 3 trades. About one POP a day there on
stocks of the list, and nothing to tell the stretch from zero. The real alerts will say how many
there are off the list.

**The first minutes after the open** (table 14 again; the operator: "too often price jumps up
when market opens at 19:30 and drop hard after 2-5 minutes"). The rule as set, the replica's POPs
on our candles (76 days): alerts of 09:30–09:35 New York gave 21 trades, 52% ending in profit,
+2.1% a trade, 43% stopped out; alerts of 09:35–11:00 gave 23 trades, 57%, +2.2%, 43%. No
difference to see, and none on Yahoo's candles either (5 and 9 trades). The first five minutes
are about half the range's trades; of the 26 real yellow alerts of 11-27 inside the range, 10
fell in the first five minutes and 16 in the first ten. The range's start was left at 09:30;
the paper run's trades are to be read by the minute after the open.

**"How to increase average?"** (tables 15–17 of `pop_band_study.py --news data/news.csv.gz`,
news from `export-news.sql`; the rule as set: buy stop +7%, half at +10%, stop −10% and to the
entry at +10%, the rest trailing 20%). The replica's POPs on Yahoo's candles (19 days, 40 trades)
/ on our candles (76 days, 125 trades). The average is a few runners' (without its best three
trades the 19-day average is +0.4%), so there are three ways and no fourth:

*Pay less a trade* (certain). Commission, IBKR's plans as known in 2026 (fixed: $0.005 a share,
$1 to 1% of the order; tiered: $0.0035 a share, $0.35 to 1%, plus about $0.003 a share to the
exchange for an order that takes liquidity and $0.0002 of clearing), in % of the trade:

| | $200 | $400 | $1,000 |
|---|---|---|---|
| fixed | 1.36% / 1.31% | 0.87% / 0.81% | 0.70% / 0.62% |
| tiered | 0.93% / 0.86% | 0.83% / 0.74% | 0.79% / 0.70% |

At $200 the tiered plan saves about 0.45 of a point a trade, all of it on stocks of $1 and over
(under $1: 1.5% on either plan; $3 and over: 1.26% fixed, 0.54% tiered).

*Pick the POPs better* (the most to gain, the least proven):

| the rule as set, by | trades | end in profit | avg |
|---|---|---|---|
| both conditions pass (pop 12%+, RVol 1m 12,000%+) | 18 / 55 | 61% / 58% | +10.2% / +4.8% |
| one or both fail | 25 / 73 | 48% / 47% | +1.2% / 0.0% |
| float under 5M | 29 / 81 | 62% / 51% | +9.2% / +2.1% |
| float 5M to 15M | 5 / 22 | 60% / 64% | +1.5% / +7.3% |
| float 15M and over | 6 / 22 | 33% / 45% | −4.6% / −2.1% |
| news in the 16 hours before | 14 / 35 | 50% / 57% | +7.3% / +6.2% |
| no news | 27 / 91 | 63% / 51% | +5.5% / +1.0% |

The two conditions already set are the best cut there is (both samples, both halves of the
longer one). A float of 15M and over is the one other thing that reads the same in both: a loss.
News before the POP reads well on the longer sample (+6.2% against +1.0%, both halves) and not on
the other (+7.3% is one trade; without it −1.1% against +2.6% for no news); the catalyst's impact
reading does not sort the few trades that have one. The script's own RVol has no rows yet.

*Keep more of a runner.* How much is sold at +10%, the rest trailing 20%:

| sold at +10% | end in profit | avg |
|---|---|---|
| two thirds | 58% / 53% | +4.6% / +1.6% |
| half (set) | 58% / 52% | +6.2% / +2.3% |
| a third | 58% / 50% | +7.7% / +3.0% |
| a quarter | 55% / 46% | +8.5% / +3.4% |
| nothing (all of it trails) | 30% / 24% | +10.8% / +4.5% |

The same order in both samples: the less sold early, the higher the average, and the share that
ends in profit hardly moves until nothing is sold. It is the runners' money (in the 19 days all of
the gain is in the half that had them), so the swings grow with it. The trail's width: 20% is
the best on Yahoo's candles (10%: +2.3%, 15%: +4.1%, 25%: +5.6%, 30%: +4.5%); on our candles the
tighter the better, which is the coarse candle's flattery.

**"What are the most profitable settings, with $2000/$400? (btw, not 'all trails')"**
(`--grid`: 540 combinations of the conditions, the buy stop, the take-profit, the part sold
there, the stop's move to the entry and the trail; dollars a day after IBKR's fixed commission at
$400 a trade; two periods that share no day: A, Yahoo's candles 11-02 → 11-27, 19 days; B, our
candles 08-14 → 10-30, 56 days). The best of 540 on a few dozen trades is mostly luck, so the
settings are read by their averages over every combination that has them, and a combination only
by standing well in both periods:

| setting | its values, A $/day / B $/day |
|---|---|
| conditions | none 37 / 4 · both 43 / 7 · both and float under 15M 45 / 9 |
| buy stop above the alert | +5% 46 / 11 · +6% 42 / 8 · +7% 44 / 4 · +8% 35 / 4 |
| take-profit | +10% 40 / 7 · +15% 41 / 6 · +20% 43 / 7 |
| sold at the take-profit | half 36 / 5 · a third 43 / 7 · a quarter 47 / 8 |
| stop to the entry at | +10% 43 / 8 · +15% 40 / 5 · +20% 40 / 6 |
| the rest trails | 15% 38 / 8 · 20% 47 / 7 · 25% 40 / 5 |

With both conditions, the stop to the entry at +10% and a 20% trail:

| buy stop, take-profit, sold | A: $/day, in profit | B: $/day, in profit |
|---|---|---|
| +7%, +10%, half (the operator's file) | $35, 61% | $4, 52% |
| +7%, +10%, a quarter | $50, 61% | $6, 45% |
| +5%, +10%, half | $42, 68% | $10, 59% |
| +5%, +10%, a quarter | $58, 68% | $15, 59% |
| +5%, +20%, a quarter | $62, 58% | $17, 44% |

So, on the replica: the conditions on, the least sold at the take-profit (a quarter here; the
operator ruled out selling nothing), the stop to the entry at +10%, a 20% trail, and the buy stop
at +5%. Where the take-profit stands is again no money either way; +10% keeps more trades in
profit. The buy stop is the one setting where this and the operator's own charts disagree: on
the real alerts of 11-27 a +5% trigger was filled by the next candle's wick twice (MNDR, POM) and
+7–8% was the better day. Period B cannot see such fills at all (our candles miss them), so its
lean to +5% is worth little; period A has it too, by less ($58 against $50). The paper run's
fills will say. About one trade a day in either period (the replica sees one real POP in seven),
so the dollars are a floor on the count and no forecast.

**Thirty days of the operator's settings, and a float condition** (`--plan`; their file after
that evening: buy stop +7%, a quarter at +10%, the stop to the entry at +10%, trail 20%, $400 a
trade, both conditions, the two ranges 04:00–05:00 and 09:30–11:00 New York). Dollars after
commission over 30 trading days, period A / period B, the replica's POPs:

| | trades in the period | 30 days | 30 days without the best trade |
|---|---|---|---|
| in the two ranges, as set | 7 / 20 | +$340 / +$20 | +$20 / −$160 |
| …and float under 15M | 6 / 17 | +$410 / +$25 | +$95 / −$155 |
| all day, as set | 18 / 40 | +$1,510 / +$185 | +$450 / −$180 |
| …and float under 15M | 17 / 32 | +$1,585 / +$180 | +$525 / −$185 |

The float condition takes out one trade in six and adds nothing that can be told from chance.
What limits the dollars is the hours: the two ranges hold 7 of the 18 trades of period A and 20
of the 40 of period B, about one trade every three days on stocks of the list (the real alerts
have more, off the list), and one trade decides whether the month is up or flat. The budget of
five trades a range was never reached (three at most).

**The hours** (`--plan`, second table; the operator: "yes, profit is the aim, lets measure that
range too", 07:00–16:00 New York). The same settings and conditions, at most five trades a range
a day, 30 trading days, period A / period B:

| it trades in (New York) | trades | 30 days | without the best trade | B's two halves, as 30 days |
|---|---|---|---|---|
| 04:00–05:00 and 09:30–11:00 (as set) | 7 / 20 | +$340 / +$20 | +$20 / −$160 | +$320 / −$275 |
| 07:00–11:00 | 12 / 22 | +$1,570 / −$60 | +$510 / −$240 | +$200 / −$325 |
| 07:00–16:00 | 16 / 35 | +$1,580 / +$160 | +$520 / −$210 | +$920 / −$600 |
| 09:30–16:00 | 12 / 32 | +$360 / +$235 | +$40 / −$130 | +$1,020 / −$555 |
| 04:00–20:00 | 18 / 40 | +$1,510 / +$185 | +$450 / −$180 | +$970 / −$600 |

07:00–16:00 has about twice the trades of the two ranges and more dollars in both periods. The
periods do not agree on where the extra comes from (A: the pre-market from 07:00, one trade of
+119% and four more; B: the middle of the day, the pre-market losing a little), and the later
half of B loses under every choice of hours. So wider hours are more chances at a runner, which
is where the money is, and not a steadier result. On the real alerts of 11-27 (`pop_live_study.py
--ranges 07:00-16:00 --portion 0.25 --off 7`): 21 alerts passing the conditions, 5 trades, all
five in profit, +3.5% a trade, against 3 trades and +1.8% in the two ranges. One day. The budget
of five was never reached on the replica; the real alerts are several times as many, so one long
range may reach it.

**The $0.50 floor under the settings of 11-30** (`--plan --minprice 0`, third table; the
operator: "after these filters and changing the trade amount, should/can we remove 0.5
minPrice?"). Their file then: the three ranges 04:00–05:00, 07:00–09:30, 09:30–16:00 New York,
buy stop +7%, a quarter at +10%, both conditions and the band no wider than 9.6%. Trades by the
alert's price, period A (Yahoo's candles, 19 days) / period B (our candles, the 56 days before):

| as set, alert priced | trades | in profit | avg | commission, % of the amount |
|---|---|---|---|---|
| under $0.50 | 1 / 3 | 0% / 0% | −10.9% / −12.3% | 1.9% / 2.0% |
| $0.50 to $1 | 3 / 3 | 100% / 33% | +19.8% / −3.1% | 1.4% / 1.5% |
| $1 to $2 | 1 / 7 | 0% / 0% | −10.9% / −8.8% | 0.9% / 0.7% |
| $2 and over | 6 / 9 | 100% / 67% | +43.3% / −2.5% | 0.8% / 0.7% |

Four trades under $0.50 in 75 days pass the conditions and all four lost; with no band limit
seven (two in profit), with no conditions 21 (a third in profit, the median a full stop, in both
periods). The commission is the part that does not depend on the sample: IBKR's fixed rate is
$0.005 a share capped at 1% of the order, so under $0.50 every order pays the full 1% and a
trade costs about 2% of its amount whatever the amount; a trade stopped at its entry after the
quarter sold (+1.7% before costs) is a small loss there and a small gain above $1. On the real
alerts of 11-27 (`pop_live_study.py --minprice 0` with the same settings): the five trades at
$0.50 and over all ended in profit (+3.5% a trade); without the floor four more come in (BFLR
$0.017, FCHL $0.011, RYDE $0.48, DOGZ $0.43), two stopped at the entry and two stopped out,
−4.6% a trade before commission, and half of the day's fills inside the ranges were under
$0.50, so they would also use up a range's five trades. Nothing here says the floor can go.
(The $1 to $2 row is the worst of the table in both periods, 27 trades with no conditions and a
quarter of them in profit: noted, not acted on; four buckets on this few trades will always
show one bad one.)

**The band limit on the 56 days before, found in the same table (11-30).** The limit was fitted
on period A (tables 18–19, Yahoo's candles) and had not been read on period B. As set against
the same without the limit:

| | A: trades, avg, 30 days | B: trades, avg, 30 days |
|---|---|---|
| both conditions and the band limit 9.6% | 10, +30.8%, +$1,887 | 19, −4.9%, −$232 |
| both conditions, no band limit | 14, +20.6%, +$1,741 | 36, +2.9%, +$167 |

In A the limit takes out four trades that lost $93 between them. In B it takes out seventeen
that made $744 between them: one runner of +$682, and the other sixteen about even, while the
nineteen it keeps lost $433. Over all 75 days the trades out of a wide band made +$651 (21
trades; −$31 without the runner) and the others +$762 (29 trades). On the real alerts of 11-27
inside the ranges the wide group was no worse either (6 trades, 67% in profit, +0.9%, against
−3.1% for the narrow group and −1.7% for the middle). So the filter holds on the 19 days it was
found on and not on the 56 before them or on the one real day: told to the operator the same
day, with the advice to let the paper run trade both groups (`maxBandWidthPct` 0; the orange
mark of v52 and `bb_w` in every decision keep them apart) until the real alerts say which.

**The exit by the band, length 30** (`pop_live_study.py` section 4d, `--bblen`; the operator, 11-30, after MNDR's
stop at the entry was touched by a cent before a run to +31%: "let's measure one more exit rule - BB bands with
Length 30 (this is important), and when candle's both open and close below its upper row we exit (and also -10%
stp), and, with the stocks which pass our settings and conditions"). BB(30, 2) on the 1m closes; all the shares
go at the close of the first candle whose open and close are both under that candle's upper line, or at the stop
10% under the buy. The same buys under every exit (buy stop +7%, the three ranges, one a ticker a day), dollars
on $400 a trade before commission: the 19 days of the replica rebuilt from the earlier trade list
(`watch_alerts.py` writes it as `periodA.csv`, and the day's real POPs from the helper's log as `today.csv`; 31
trades), the real alerts of 11-27 (9) and of 11-30 (8), all inside the ranges:

| the exit | 19 days | 11-27 | 11-30 |
|---|---|---|---|
| as set (a quarter at +10%, stop to the entry, trail 20%) | +$1,496 | +$132 | +$135 |
| the band, length 30, stop −10% (asked) | +$636 | +$37 | +$118 |
| …length 20 | +$418 | +$127 | +$155 |
| …a quarter at +10%, the rest by the band | +$585 | +$97 | +$60 |
| …the band with the stop to the entry at +10% | +$746 | +$126 | +$118 |
| …the band sells half, the other half trails 20%, stop to the entry at +10% | +$1,345 | +$89 | +$151 |

With the conditions (13 trades of the 19 days): as set +$1,196, the band +$776, half and half +$1,174 (and +15.0% a
trade without its best one against +10.9%). MNDR 11-30 on TWS's own candles: as set +$7, the band +$87. The band
takes the straight run near its top (DCX +102% against +41%, AKAN +53% / +27%, CRIS +38% / +17%, UFG +28% / +13%)
and sells the runner that pauses and goes again at the pause (PARA +7% against +169%, OMH +5% / +115%, NWGL +7% /
+51%, SMX +7% / +24%); without the move to the entry it also takes the whole stop where the exit as set is out at
+1.7% (WCT, BYAH, NCT). Length 30 against 20: 30 ahead on the 19 days, 20 on both real days. So the band alone is
the steadier and poorer exit once more (tables 18–19 said it of length 20), and the half-and-half is the form worth
taking to more data: the 56 days before need the rows exported again (they were lost with the scratchpad), and from
11-30 the helper keeps TWS's candles for every POP.

**The exits put together** (`pop_live_study.py` section 4e, `--show N` lists a rule's trades; the operator, 11-30,
with PARA's chart, the band's upper line in red and the POP's basis in orange: "my preferred exits would be - both
open and close under red line or close under orange line, or our current exit rule. I'd like to combine all of
them and construct the best exit rule and measure with it"). One engine (`play_mix`) with the pieces: the stops as
set (−10%, to the entry at +10%, the 20% trail), the quarter at +10%, the band's signal (BB 30: a candle that opens
and closes under the upper line; it sells all or half), the basis's signal (a close under the SMA of 15 closes: it
sells all). Sixteen rules on the same buys: the 19 replica days less 11-27, the real alerts of 11-27 and of 11-30
(`all.csv` from `watch_alerts.py`'s two files and the 11-27 export; `--fit 3.5`). Dollars on $400 a trade before
commission, with the conditions (17 trades) / every yellow alert inside the ranges (44), and the same without the
two best trades:

| the rule | sum | without the two best |
|---|---|---|
| 1 as set: a quarter at +10%, stop to the entry, trail 20% | +$1,352 / +$1,552 | +$395 / +$418 |
| 2 the band alone | +$639 / +$369 | +$170 / −$160 |
| 3 the basis alone (out at a close under it), stop −10% | +$1,279 / +$707 | +$116 / −$456 |
| 4 the basis with the stop to the entry | +$1,358 / +$995 | +$194 / −$168 |
| 5 the band or the basis, whichever is first | +$639 / +$335 | +$170 / −$194 |
| 7 the band sells half, the basis the rest, stop to the entry | +$1,000 / +$727 | +$247 / −$26 |
| 9 a quarter, stop to the entry, the rest at the basis or the trail | +$1,223 / +$1,055 | +$342 / +$174 |
| 11 the band sells half, the rest trails 20%, stop to the entry | +$1,143 / +$1,193 | +$347 / +$397 |
| 12 the basis or the trail, stop to the entry, no take-profit | +$1,474 / +$1,228 | +$325 / +$79 |
| 14 as set with the stop moved to 3% under the entry | +$1,319 / +$1,457 | +$362 / +$324 |
| 16 as set with no move to the entry | +$1,257 / +$1,293 | +$300 / +$160 |

Nothing made of these pieces beats the exit as set: it is first or second on every column, and the one rule ahead
of it on one column (12, on the 17) is far behind on the 44. What each signal does: the basis rides the long straight
run best (PARA +225% against +169%; MNDR 11-30 +14% against +1.8%) and is shaken out of the runner that dips under
it early (OMH −0.1% against +115%, SMX +4.5% / +24%), and alone it ends three trades in four at a loss, because a
close under the basis after a buy 7% above the POP has usually given the gain back; the band sells the straight run
near its top and the runner at its first pause. The move of the stop to the entry, which cost MNDR, pays for itself:
with 3% or 5% of room, or without it, the sum is lower. Two trades (PARA, OMH) are over half of every sum and 44
trades cannot rank rules this close, so this says "not beaten", not "best": the 56 days before and the helper's TWS
candles are the next reading.

**The real TURN alerts under a plain bracket** (`turn_live_study.py`, `export-turns.sql`; the operator, 11-30: "can
we measure TURN alerts with 5% TP and 10% STP, with the same conditions and rules?"). The script sent TURNs on one
day only, the afternoon of 2026-11-25 (296 alerts from 11:37 New York, v47's first hours; none is stored for 11-27
or 11-30, so the setup is off in the operator's 1-minute alert since). On Yahoo's candles, 162 priced $0.50 and
over, 132 inside the ranges, one trade per ticker, before commission:

| | trades | take-profit first | stopped | open at the day's end | avg | sum on $400 |
|---|---|---|---|---|---|---|
| bought at the alert's price, +5% / −10%, the ranges and conditions | 73 | 55% | 11% | 25 | +2.1% | +$607 |
| …the basis had fallen 10% and over | 47 | 62% | 13% | 12 | +2.1% | +$396 |
| …under 10% | 44 | 50% | 14% | 16 | +1.6% | +$275 |
| the waiting buy +7%, +5% / −10% | 10 | 40% | 30% | 3 | −1.5% | −$61 |
| at the alert's price, +3% / −10% | 73 | 71% | 8% | 15 | +1.7% | +$493 |
| at the alert's price, +10% / −10% | 73 | 30% | 11% | 43 | +2.8% | +$815 |

A TURN is a bounce, so it is bought at its alert: the buy stop 7% higher fills one time in ten and loses. At the
alert's price the bracket came out ahead that afternoon, with commission (0.7–1.4% of a trade at these prices)
taking half of it. Seventy-three trades at once are not what the automation does: with a range's five trades it
would have had the first five (+5.4%, −3.7%, +5.0%, −11.6%, +5.0%: about nothing). One afternoon, the day before
a holiday; the measurement before the build (`basis_bounce_study.py`) had it at about break-even after a 10% fall.
To learn more the setup has to be switched on in the alert again.

"if trailing stop?" (the same script's last tables; bought at the alert's price, the same 73 trades): trailing 5%
from the buy −0.5% a trade (−$151), 10% +0.7% (+$211), 15% +1.2% (+$351), 20% +1.4% (+$417), half at +5% with the
rest trailing 10% +0.8% (+$237), the POP's exit as set +1.8% (+$526), against +2.1% (+$607) for the +5% / −10%
bracket. No TURN of that afternoon ran: the best trade under any trail is +14% to +18%, so there was nothing for a
trail to hold on to, and a tight one is shaken out (38% of the trades end at the 5% trail's first stop). Under the
wide trails most trades are still open at the day's end, so those rows are mostly the 20:00 price.

**The plain bracket on the POPs** (`pop_live_study.py` section 4f; the operator, 12-01, after the TURN tables: "if
our POPs with +5% / −10% ?"). The same buys as the exits above (`all.csv`: 17 trades with the conditions / 44 for
every yellow alert inside the ranges), dollars on $400 a trade before commission, and the same without the two best
trades:

| | take-profit first | avg | sum | without the two best |
|---|---|---|---|---|
| the waiting buy +7%, the exit as set | | +19.9% / +8.8% | +$1,352 / +$1,552 | +$395 / +$418 |
| the waiting buy +7%, +5% / −10% (asked) | 94% / 84% | +4.1% / +2.5% | +$276 / +$435 | +$236 / +$395 |
| …+3% / −10% | 94% / 91% | +2.2% / +1.7% | +$148 / +$306 | +$124 / +$282 |
| …+10% / −10% | 82% / 64% | +7.1% / +3.0% | +$480 / +$527 | +$400 / +$447 |
| …+20% / −10% | 59% / 39% | +8.5% / +1.8% | +$578 / +$320 | +$386 / +$128 |
| bought at the alert's price, +5% / −10% (41 / 100 trades) | 63% / 65% | −0.4% / −0.2% | −$70 / −$85 | −$111 / −$149 |

Behind the waiting buy a POP reaches +5% more than five times in six, so the small bracket is steady (+2.5% a trade,
about +1.5% after commission) and makes about a third of the exit as set, whose sum is the two or three runners a
+5% target sells at +5%. Without the two best trades the two are level. Bought at the alert's price, as the TURN
was, the same bracket loses: the waiting buy is what makes the POP's entry. Selling more at +5% and keeping the
stops for the rest (`--half 5 --portion 0.25 / 0.5 / 0.75`) moves the sum from +$1,529 through +$1,164 to +$799 on
the 44 and leaves the sum without the two best trades where it was (+$400): what is sold early is steady, what is
kept is the chance at a runner.

**In at the alert, out under the basis, no stop** (`pop_live_study.py` section 4g; the operator, 12-01: "enter at the
alert price (without waiting), exit when both open and close under the POP basis (that orange line), without STP,
and with out conditions and settings", read as "with our" and shown without them too). Bought at the POP candle's
close; everything goes at the close of the first later candle whose open and close are both under the SMA of 15
closes. `all.csv` again, dollars on $400 a trade before commission:

| | trades | in profit | median | worst | sum | without the two best |
|---|---|---|---|---|---|---|
| the conditions, inside the ranges: the rule as asked | 41 | 37% | −2.1% | −23.6% | +$1,296 | −$1 |
| …the waiting buy +7% and the exit as set (what it does) | 17 | 88% | +1.8% | −10.9% | +$1,352 | +$395 |
| no conditions, inside the ranges: the rule as asked | 100 | 35% | −3.4% | −66.9% | +$1,104 | −$327 |
| …the waiting buy +7% and the exit as set | 44 | 64% | +1.7% | −10.9% | +$1,552 | +$418 |

The same money from more than twice the trades, one in three of them in profit, and all of it two trades: PARA
alone is +$991 of the +$1,296 (+248%, against +169% under the exit as set), and without PARA and SLGL the rule is
at nothing or under it. It holds a run better (MNDR 11-30 +25% against +1.8%, SLGL +76% against +71%) and pays for
that with a small loss on most other POPs, since a POP bought at its own close has to fall back through the basis
before it is sold, and with no stop the worst trades are −24% and −67%. A stop 10% under the buy hardly changes the
sum; the close alone under the basis, or the waiting buy in front of this exit, are no better.

**The BACK as the pullback entry, once more** (`pop_live_study.py` section 4h, `--backs`, `export-backs.sql`; the
operator, 12-01: "check BACK alerts once again, treat them as a pullback, only after the YELLOW POP (with bb width
filter applied) and after the POP alert within the 10 candles only … with -5% STP and the same TP as our current
rule"). Bought at the BACK's price, the stop 5% under it, the rest as set (a quarter at +10%, the stop to the entry
at +10%, the 20% trail), inside the ranges. The real BACK alerts of 11-27 and 11-30 (169; 57 after a yellow POP,
42 of those within 10 candles) / the BACK worked out from the POPs of `all.csv` on the candles:

| | trades | in profit | stopped | avg | sum on $400 |
|---|---|---|---|---|---|
| as asked: a yellow POP out of a band ≤ 9.6%, the BACK within 10 candles, stop −5% | 13 / 19 | 23% / 26% | 77% / 74% | −1.4% / −2.1% | −$71 / −$156 |
| …the stop at −10% | 13 / 19 | 23% / 32% | 62% / 58% | −3.7% / −4.1% | −$190 / −$309 |
| within 10 candles, no band filter, stop −5% | 22 / 29 | 32% / 41% | 68% / 59% | −0.6% / −0.4% | −$48 / −$45 |
| every BACK after a yellow POP, stop −5% | 30 / 41 | 37% / 41% | 63% / 59% | −0.1% / +2.9% | −$17 / +$479 |
| after a gray POP, within 10 candles, stop −5% | 39 / — | 26% | 72% | −2.8% | −$437 |

Three BACKs in four are stopped at −5% within minutes (ten of the thirteen real ones; the winners are BRAI +20%,
APUS +24% and XCUR +1.7%): the candle that bounces off the basis is usually followed by another dip of that size,
which on these stocks is a minute's ordinary range, and a wider stop only makes the same losses larger. The early
BACK and the narrow band do not help; the one row above zero stands on one trade. Against the same POPs' own trades
as the automation takes them (the waiting buy, 17 trades, 88% in profit, +$1,352) the BACK stays what it measured
as on 11-26 and 11-30: no entry to automate.

**The pullback bought at the line** (`pop_live_study.py` section 4i; the operator, 12-01, with POM's chart, whose BK
candle of 11-27 dips to the basis near 4.0 and closes at 4.5: "you should not buy at the candle close, but as a
pullback we need to try to enter at row touch/bounce"). The rule of 4h with the buy moved: after a yellow POP out
of a band ≤ 9.6%, the first candle within 10 candles whose low reaches the basis as the candle before left it,
bought there (a waiting limit at the line), stop 5% under the buy, the take-profit side as set. In the candle of
the buy the low is asked against the stop and only the close counts as traded after it. Worked out from the POP
alerts on the candles (no alert fires at the touch). The real POPs of 11-27 and 11-30 / every POP of `all.csv`,
inside the ranges, dollars on $400 a trade before commission:

| | trades | in profit | stopped | avg | sum | without the two best |
|---|---|---|---|---|---|---|
| as asked: a narrow band, the touch of the line within 10 candles, stop −5% | 21 / 30 | 67% / 57% | 29% / 40% | +3.1% / +1.5% | +$257 / +$176 | +$51 / −$30 |
| …bought 1% above the line | 26 / 37 | 58% / 54% | 38% / 43% | +1.5% / +0.7% | +$158 / +$110 | −$46 / −$93 |
| …the stop at −10% | 21 / 30 | 71% / 63% | 14% / 27% | +3.3% / +1.1% | +$277 / +$128 | +$70 / −$78 |
| …no band filter | 37 / 56 | 54% / 45% | 46% / 54% | +1.1% / −0.4% | +$158 / −$78 | −$48 / −$284 |
| …within 20 candles | 32 / 52 | 59% / 52% | 38% / 46% | +3.0% / +2.2% | +$388 / +$458 | +$151 / +$114 |
| …only on tickers the POP's own buy did not trade (added to it) | 18 / 25 | 67% / 60% | 28% / 36% | +3.7% / +2.3% | +$267 / +$234 | +$61 / +$27 |
| the BACK bought at its close (4h) | 13 / 19 | 23% / 26% | 77% / 74% | −1.4% / −2.1% | −$71 / −$156 | |

Where the buy is makes the rule: at the line the same pullbacks are in profit two times in three, at the bounce
candle's close one time in four, because the close is 5–10% above the line and the 5% stop then sits where the
price has just been. The band filter helps here in both sets, and the touch can be had beside the POP's own trade
(the tickers the waiting buy did not take). It is small next to the waiting buy on the days with a runner (+$1,352
on 17 trades over the whole file), a few percent a trade before commission, with one or two trades carrying it
(POM +37%). What the numbers assume and a live order would have to do: a buy resting at the basis, which moves
every minute; nothing sends an alert at the touch today (the script's BACK fires at the bounce's close), and
Yahoo's pre-market lows are not TradingView's.

"ok, if +10% / -10%, not trailing?" (the same section's last tables): the same buy at the line under a plain bracket,
the real POPs of 11-27 and 11-30 (21 trades) / every POP of `all.csv` (30; its 19 earlier days hold only the POPs
whose waiting buy had filled, so the two real days are the fair set):

| the buy at the line, then | in profit | stopped | avg | sum | without the two best |
|---|---|---|---|---|---|
| the stops and take-profit as set, stop −5% | 67% / 57% | 29% / 40% | +3.1% / +1.5% | +$257 / +$176 | +$51 / −$30 |
| +10% / −10% (asked) | 76% / 67% | 14% / 27% | +5.3% / +3.2% | +$443 / +$385 | +$335 / +$277 |
| +10% / −5% | 67% / 57% | 29% / 40% | +4.5% / +3.0% | +$377 / +$354 | +$269 / +$247 |
| +5% / −10% | 86% / 73% | 10% / 23% | +3.7% / +1.4% | +$311 / +$173 | +$233 / +$95 |
| +15% / −10% | 67% / 53% | 14% / 33% | +5.3% / +2.1% | +$441 / +$256 | +$315 / +$130 |
| +10% / −10% on the tickers the POP's own buy did not trade | 72% / 64% | 17% / 28% | +4.5% / +2.7% | +$323 / +$268 | +$215 / +$161 |

On the real days the +10% / −10% bracket ends 14 of 21 at the take-profit, 3 at the stop and 4 open at the day's
end, and it does not stand on two trades as the trailing form does: a pullback bought at the line is a bounce of
ten percent or so more often than the start of a runner, which is what the TURN's afternoon said of its own bounce.
The same two days under the automation as it runs: 8 trades, +$367; the two together, on different tickers, about
+$690. Two days, Yahoo's candles, a fill assumed at a line that moves every minute, and no alert at the touch yet.

**The MACD as a condition on the pullback** (`pop_live_study.py` section 4j, `--macd fast,slow,signal`; the operator,
12-01, with their BACK settings, the MACD green with lengths 3 / 12 / 5: "can you apply this MACD settings to you BK
study and run again our latest measurement? In TV, such filter is removing too many low-quality BKs"). The pullback
after a yellow POP out of a narrow band, within 10 candles, the real POPs of 11-27 and 11-30 / every POP of
`all.csv`, dollars on $400 a trade before commission, under +10% / −10%:

| | the script's 12 26 9 | the operator's 3 12 5 |
|---|---|---|
| the BACK at the bounce's close (the MACD green at that close), bought there | 14 / 19 trades, 21% / 32% in profit, −$303 / −$271 | 9 / 12 trades, 33% / 42%, −$119 / −$83 |
| the buy at the line, no MACD asked | 21 / 30 trades, 76% / 67%, +$443 / +$385 | the same |
| …the MACD green as the candle before the touch closed | 20 / 29, 75% / 66%, +$403 / +$345 | 11 / 16, 73% / 62%, +$211 / +$160 |
| …not green then | 1 / 1 | 10 / 14, 80% / 71%, +$232 / +$225 |
| …the MACD green at the touch itself (the line's price as the candle's) | 20 / 29 | 0 / 0 |

At the bounce's close the faster MACD does what they saw on the chart: a third fewer BACKs and better ones (a third
in profit against a fifth), and still a loss bought at that close. At the line it has nothing to say: with these
lengths the MACD is never green at the touch itself (the price has just fallen to the line, which is what turns a
3-candle average down), and read a candle earlier it cuts the trades in two halves that do the same. The slow MACD
is green on nearly every touch, so it does not sort them either. So v53's touch asks no MACD, and the setting keeps
its use for "The bounce's close". Two days.

**The BK the operator wants automated** (`pop_live_study.py` section 4k; 12-01: "I want to add our BKs to our
automation … it must be within 10 candles only after the yellow POPs; it must be below its POP alert; exit rule can
be the same as POP"). The touch within 10 candles of a yellow POP, only when its price is under the POP alert's,
the POP's exit with its stop at −10%, inside the ranges; the real POPs of 11-27 and 11-30 / every POP of `all.csv`
(the two real days are the fair set), dollars on $400 a trade before commission:

| | trades | in profit | avg | sum | without the two best |
|---|---|---|---|---|---|
| as asked, bought at the line | 33 / 49 | 67% / 59% | +1.8% / +2.7% | +$236 / +$531 | −$30 / −$170 |
| as asked, bought 1% above the line (where v53's alert fires by default) | 39 / 59 | 64% / 61% | +0.4% / +1.6% | +$66 / +$379 | −$138 / −$310 |
| the touches at or over the POP's alert (what the rule leaves out) | 5 / 8 | 60% / 50% | −0.3% / −2.7% | −$5 / −$86 | |
| as asked, and the POP's band ≤ 9.6% | 19 / 26 | 74% / 65% | +3.7% / +1.6% | +$283 / +$170 | +$76 / −$36 |
| as asked, and the POP's two conditions | 13 / 15 | 62% / 53% | +0.4% / −1.1% | +$20 / −$67 | |
| as asked, only on tickers the POP's own buy did not trade | 31 / 45 | 65% / 60% | +0.9% / +2.7% | +$110 / +$492 | |
| as asked, under +10% / −10% in place of the POP's exit | 33 / 49 | 67% / 61% | +2.4% / +1.5% | +$313 / +$284 | +$205 / +$177 |

"Under the POP's alert" leaves out one touch in eight and those few lose, so it costs nothing. As asked it is a
couple of percent a trade before commission and stands on two trades; the band's limit on the POP makes it steadier
on the real days, and the plain bracket takes the weight off the two best trades. The level matters: 1% above the
line is clearly worse than the line under the POP's exit, so the script's "% above the basis" for the BACK wants to
be 0 for this.

**The green POP** (section 4l; 12-01, while the BK was being built into the helper: "one rule, maybe can be applied
only to BKs, that POP should be green candle only"). The BK as the helper runs it (the line within 10 candles, under
the POP's alert, the POP's band ≤ 9.6%) split by the POP candle's colour on these candles (close over open; a doji is
not green). Run the same evening as 4k was run again: the Yahoo cache had grown since, so 4k's first row now reads 34
trades and +$195 on the real days (40 BACKs), and its band row 19 trades and +$251. The real POPs of 11-27 and 11-30 /
every POP of `all.csv`, dollars on $400 a trade before commission:

| | trades | in profit | avg | sum | without the two best |
|---|---|---|---|---|---|
| the helper's rule, the POP's exit | 19 / 26 | 68% / 62% | +3.3% / +1.3% | +$251 / +$138 | +$44 / −$68 |
| …and the POP candle green (the operator's rule) | 17 / 22 | 65% / 55% | +2.9% / +0.3% | +$197 / +$29 | −$9 / −$177 |
| …the POP candle not green (what the rule leaves out) | 2 / 4 | 100% / 100% | +6.7% / +6.8% | +$54 / +$109 | |
| the helper's rule, +10% / −10% | 19 / 26 | 68% / 62% | +4.4% / +2.7% | +$331 / +$276 | +$223 / +$169 |
| …and the POP candle green | 17 / 22 | 65% / 55% | +3.7% / +1.3% | +$251 / +$116 | +$143 / +$9 |
| no band limit, the POP candle green; the POP's exit | 29 / 40 | 59% / 52% | +1.0% / +2.5% | +$115 / +$393 | −$151 / −$307 |
| no band limit, the POP candle not green; the POP's exit | 7 / 12 | 86% / 75% | +3.5% / +2.4% | +$97 / +$113 | |

After a POP out of a narrow band, nearly every POP candle is green (it is a candle whose high ran 10% over the basis),
so the rule takes out two trades on the real days and four in all, and those few won. Too few to say the rule is
wrong, but nothing here says it helps; the stored `body` of every POP (script v54) is what will decide it. Built as
asked (`auto.backNeedGreenPop` in the helper, on in the operator's file), and said so to them.

**The BK as the helper buys it** (section 4m; 12-01: "Can we measure BK with these rules, with the today and yesterday
data?"). Every rule of the helper's BK channel (`tools/tws-bridge` README "The BK channel"): a yellow POP; the touch of
the line within 10 candles; under the POP's price; the POP's band ≤ 9.6% (the alert's own `bbw` when it has one); the
POP candle green (the alert's `body` when it has one, else close over open); $0.50 and up, inside the ranges; one a
ticker a day, five a range; the POP's exit. The real POP alerts of 11-27, 11-30 and 12-01 (to 06:00 New York) from
`export-pops.sql` (which now also exports `bb_w` and `body_pct`), on the helper's own TWS candles where it had saved
them (`--tws tools/tws-bridge/logs/candles`: 11-30's files, which reach back into 11-27) and Yahoo's elsewhere (12-01's
files come three hours after a stock's last POP). Dollars on $400 a trade before commission (about $3–4 a trade):

| | trades | in profit | sum | without the two best |
|---|---|---|---|---|
| 11-27 | 7 | 86% | +$243 | +$36 |
| 11-30 | 8 | 38% | −$95 | −$185 |
| 12-01 (pre-market) | 1 | 100% | +$7 | |
| the three days | 16 | 62% | +$155 | −$51 |
| …bought 1% / 2% above the line | 16 / 16 | 62% / 56% | −$9 / +$83 | |
| …under +10% / −10% | 16 | 62% | +$169 | +$61 |
| without the green POP | 18 | 61% | +$67 | −$131 |
| without the band's limit | 21 | 62% | +$182 | −$65 |
| only the three rules first asked | 23 | 61% | +$94 | −$153 |

One good day and one bad one; POM on 11-27 (+37% from the line after a 300% POP candle) is most of the sum. On 11-30
four of eight hit the −10% stop (LICN in the minute of the touch: a candle that fell through the line). On these
candles the green POP kept out trades that lost (the Yahoo-candle check of 4l said the opposite: a candle's colour can
differ between the two sources, and both samples are tiny). "Under the POP's price" took nothing out on these days.
The entry's price matters as much as the rule: the helper's real fills (the ask + 3% a few seconds after the touch) are
what to grade next.

**What would cut the BK's losses** (section 4n; 12-01: "what indicator or filter should we apply to reduce those
losses?", then "we need to improve winrate and avarage profit"). 4m's trades (the helper's rule, bought at the line)
under other exits and other buy prices, and split by what was known at the touch. The three real days (16 trades, TWS
candles where saved) / `all.csv` (20 trades, Yahoo; it shares 11-27 and 11-30 with the first set), dollars on $400 a
trade before commission:

| | in profit | avg | sum | without the two best |
|---|---|---|---|---|
| the POP's exit, stop −10% (as set) | 62% / 55% | +2.4% / +0.4% | +$155 / +$31 | −$51 / −$175 |
| the POP's exit, stop −5% | 62% / 55% | +3.8% / +2.3% | +$246 / +$183 | +$40 / −$23 |
| all the shares at +7%, stop −5% | 75% / 65% | +4.5% / +3.1% | +$286 / +$244 | +$183 / +$141 |
| all the shares at +5%, stop −5% | 81% / 65% | +3.4% / +1.4% | +$214 / +$113 | +$152 / +$53 |
| sold at a 1m close under the basis (and the POP's exit) | 25% / 15% | −1.1% / −2.2% | −$67 / −$179 | |
| +7% / −5%, bought 1% over the line | 62% / 55% | +2.8% / +1.7% | +$180 / +$136 | +$84 / +$40 |
| +7% / −5%, bought 2% over the line | 56% / 45% | +1.8% / +0.3% | +$116 / +$21 | +$26 / −$69 |

Five of the six losers were the full −10% stop: a nearer stop and a nearer take-profit for all the shares raise both
the win rate and the average on both sets, and the sum no longer stands on the two best. A close under the basis is
no exit for a buy at the basis (it sells most winners). The price of the buy counts as much as the exit: every 1% over
the line costs about a third of the sum. Nothing read at the touch sorted the trades on both sets: the basis was
rising at every touch; the hour split the other way on each set; the pullback's volume and the session VWAP need TWS
candles and had 6 and 8 trades. So the suggestion is no filter yet: the buy at (or very near) the line and the
bracket +7% / −5%, then the logged BKs to judge both.

**The BK's exit on the POPs** (section 4o; 12-01: "can we measure POPs with this exit rule, and compare results with
current one?"). The POP's entry and rules as set (the waiting buy +7%, the ranges, the two conditions, the floor), the
exit as set (a quarter at +10%, the stop −10% and to the entry at +10%, the rest trailing 20%) against the BK's, all the
shares at +7% and the stop at −5%. The three real days (TWS candles where saved) / `all.csv` (19 days; Yahoo; its
earlier days the replica's POPs whose waiting buy filled), dollars on $400 a trade before commission:

| | trades | in profit | avg | sum | without the two best |
|---|---|---|---|---|---|
| as set: the exit as set | 8 / 16 | 100% / 88% | +10.4% / +20.5% | +$332 / +$1,310 | +$42 / +$353 |
| as set: all at +7% / −5% | 8 / 16 | 100% / 88% | +7.0% / +5.4% | +$225 / +$345 | +$168 / +$288 |
| every yellow POP in the ranges: the exit as set | 19 / 43 | 68% / 63% | +2.6% / +8.8% | +$196 / +$1,510 | −$152 / +$377 |
| every yellow POP in the ranges: all at +7% / −5% | 19 / 43 | 68% / 65% | +2.9% / +2.5% | +$222 / +$428 | +$165 / +$371 |

The win rate is the same under both. The POP's own exit makes its money on the runners its trail keeps (PARA, OMH,
SLGL; one on 11-30), so its sum is far higher on the larger set and leans on a few trades; the BK's exit caps every
winner at +7% and gives a steadier, smaller sum. For the POPs the exit as set stays (the operator's choice of 11-30,
"great, our exit is the best", holds); the BK's pullback is a different trade, bought at the line, where 4n found the
nearer exit better.

**Can the BK be improved further** (sections 4p, 4q; 12-01: "we need to improve BKs even further. I'm sure it can be
imporve as our POP's exit rule"). 4m's trades, the three real days (16) / `all.csv` (20), dollars on $400 a trade
before commission (these two sections take a target as reached at its price, with no gain for a gap over it, so the
first row reads lower than 4n's):

| | in profit | avg | sum | without the two best |
|---|---|---|---|---|
| at the line, all at +7%, stop −5% (the helper's now) | 75% / 65% | +3.7% / +2.5% | +$239 / +$197 | +$183 / +$141 |
| half at +7%, stop −5%, the rest trailing 20% (the best of 4p's 84 exits of the POP's shape by its sum) | 75% / 65% | +4.0% / +2.6% | +$259 / +$204 | +$107 / +$52 |
| three quarters at +7%, the rest trailing 20% (the best of them without the two best trades) | 75% / 65% | +3.9% / +2.5% | +$249 / +$201 | +$145 / +$97 |
| …with the stop to the entry at +5% | 69% / 60% | +3.5% / +1.9% | +$221 / +$150 | +$120 / +$49 |
| a buy 1% under the line (fewer fill) | 73% / 56% | +3.5% / +1.3% | +$153 / +$85 | +$97 / +$29 |
| a buy 2% under the line | 62% / 40% | +2.1% / −0.8% | +$69 / −$31 | |
| all at the run's high (the bounce's own target) | 62% / 50% | +4.3% / +2.2% | +$276 / +$178 | +$154 / +$55 |
| out after 15 candles with neither exit reached | 69% / 60% | +3.0% / +1.5% | +$190 / +$120 | +$134 / +$64 |

Nothing beats the plain +7% / −5% at the line on both sets once the two best trades are set aside: a part kept to
trail adds a little and all of it from the best two; the stop to the entry costs win rate (a pullback often dips back
to the buy before it goes); a lower buy fills less and keeps the falling ones; the run's high as the target lowers the
win rate; a time stop cuts bounces that take their time. A pullback to the line is a bounce, not a breakout, and a fixed
target suits it. What is left to improve is which BKs to take, and 16 trades cannot say that: the helper logs every
reading for each BK (`auto_back`, the `auto_quote` spread, the TWS candles), to be graded on its paper fills.

**The MACD 12 26 9 on the BK at the touch** (section 4r; 12-01: "can we measure using 'The touch of the basis' and
applying MACD filter with default 12/26/9?"). 4m's trades under the helper's exit (all at +7%, stop −5%): the slow MACD
is green at 14 of the 16 touches on the real days and 19 of 20 in `all.csv`, at the touch itself and as the candle
before closed alike (the pop has lifted its line far over its signal, and a pullback of a few candles does not turn
it). Asked as a filter it takes out 2 trades (one won, one lost; +$2 between them) / 1 (a winner): 79% / 63% in profit,
+$237 / +$169, against 75% / 65% and +$239 / +$197 without it. It sorts nothing; with 3 12 5 it is red at every
touch (4j). No MACD rule for the BK at the touch.

**The runners the rules missed: JEM and OMH** (section 4s; 12-01: "JEM is almost 800%, but we got -10%", "OMH as
well"). JEM's run after 09:50 New York gave only gray POPs (the volume test: the stock already trading heavily, no
candle 10× the 20 before), and the one trade a stock had been taken (its yellow POP of 07:26, stopped); OMH's yellow
POP of 09:36 (4.69, then 11.5) was skipped for a pop of 10.9% (the condition asks 12%). The POP rule as set on every
real POP of 11-27, 11-30 and 12-01 (to 13:45 New York), dollars on $400 a trade before commission:

| | trades | in profit | sum | without the two best |
|---|---|---|---|---|
| the yellow POPs, one trade a stock (as set) | 12 | 83% | +$302 | −$31 |
| the gray POPs alone | 21 | 33% | −$527 | −$595 |
| …the gray ones with the script's RVol 1m 50,000%+ | 5 | 40% | −$62 | |
| yellow and gray | 31 | 48% | −$288 | −$620 |
| yellow, and gray 'in play', up to 2 trades a stock | 18 | 67% | +$195 | −$149 |
| the yellow POPs without the pop-size condition (would have taken OMH) | 23 | 65% | +$180 | −$168 |
| the yellow POPs without either condition | 32 | 56% | −$66 | −$414 |

The gray POPs lose as a group, so the volume test pays for itself; so does the 12% condition; a second trade of a
stock adds nothing on the yellow POPs. And taken, the runners give much less than their day: JEM's gray POP of 09:55
(bought 4.56) leaves at 5.39 (+15%) when the trail of 20% is hit at 10:25, before the leg to 17; its next gray POP
(12.22) is stopped; OMH's POP without the condition makes +7% (the trail out at 5.37, before 11.5). (JEM's yellow
trade reads +1.7% on Yahoo's candles here and −10.9% on the helper's TWS candles: their 07:26–07:30 differ.)

**The pop-size condition's number** (section 4t; 12-01: "what if decrease 12% rule to 10%?"). The script sends a POP only
once the pop is 10% over the basis, so 10% asks nothing. The POP rule otherwise as set, one trade a stock; the three
real days (11-27, 11-30, 12-01 to 13:45 New York) / `all.csv` (19 days), dollars on $400 a trade before commission:

| the pop at least | trades | in profit | avg | sum | without the two best |
|---|---|---|---|---|---|
| 10% (no condition) | 23 / 31 | 65% / 71% | +2.1% / +10.3% | +$189 / +$1,281 | −$159 / +$324 |
| 11% | 14 / 21 | 71% / 67% | +4.0% / +13.4% | +$223 / +$1,122 | −$118 / +$166 |
| 12% (as set) | 12 / 16 | 83% / 88% | +6.5% / +20.5% | +$310 / +$1,310 | −$31 / +$353 |
| 13% | 10 / 14 | 80% / 86% | +7.4% / +23.1% | +$296 / +$1,296 | −$45 / +$339 |
| 15% | 6 / 8 | 100% / 88% | +13.3% / +16.9% | +$318 / +$539 | +$28 / +$52 |

At 10% the rule takes about twice the trades for the same sum or less, a lower win rate and a third of the average
(and twice the commission); 12% to 13% is where both sets are best. 12% stays.

**The candle after the POP over the band, bought at its close** (section 4u; 12-02: "check if the next candle after the
POP closes above that bb upper row", "we enter right at the close, exit rules the same as current one"). BB(20, 2) on
the 1m closes; the POP rule and exit as set otherwise. The three real days (11-27, 11-30, 12-01 to 14:27 New York) /
`all.csv` (19 days), dollars on $400 a trade before commission:

| | trades | in profit | avg | sum | without the two best |
|---|---|---|---|---|---|
| as now (the waiting buy +7%) | 12 / 16 | 83% / 88% | +6.8% / +20.5% | +$327 / +$1,310 | −$31 / +$353 |
| asked: the next candle closes over the band, bought at that close | 37 / 32 | 38% / 59% | −3.5% / +8.2% | −$511 / +$1,045 | −$737 / +$114 |
| every POP bought at the next candle's close (the band not asked) | 56 / 42 | 41% / 62% | −2.5% / +7.0% | −$568 / +$1,183 | −$850 / +$252 |
| the POPs the band leaves out, bought at that close | 21 / 11 | 48% / 64% | −1.1% / +2.2% | −$93 / +$95 | |

The band on the next candle does not sort the POPs (the ones it leaves out do no worse a trade), and buying at that close
takes three times the trades at half the win rate. What sorts them is the waiting buy: it buys only a POP that goes on
another 7% within five minutes, and every POP whose buy filled had its next candle over the band anyway (the POPs the
band takes, bought as now, are exactly the trades as now). On the larger file the rule's sum stands on PARA (+178%),
NWGL and SLGL, which the waiting buy takes too.

**The trail at 10% instead of 20%** (12-02: "what if the check with 10% trail instead of 20%?"; `--trail`, default 20).
The exit as set otherwise, the trades of 4u; the three real days / `all.csv`, $400 a trade before commission: the
waiting buy as now, +$314 / +$1,310 at 20% against +$257 / +$529 at 10% (without the two best: −$31 / +$353 against
+$66 / +$213); bought at the close of a candle after the POP over the band, −$512 / +$1,045 against −$375 / +$392. The
win rate is the same (the trail moves only once the trade is 10% up). The tighter trail keeps more of the ordinary
winners and sells the runners early (PARA, NWGL, SLGL give back far more than the rest gain): 20% stays.

**Stepped trails, and the band's candle + 5%** (section 4v; 12-02: "5% trail till +15% and when price hits the 15%
change trail to 10%, and after 30-40% change it to 20%", and "change enter rule from candle close to candle close +
5%"). The trail in steps on the highest price (5%, 10% from +15%, 20% from +30% or +40%), read two ways: from the buy (the
stop starts 5% under it) or from +10% as the trail does now; the quarter at +10% and the stop to the entry kept. The
three real days / `all.csv` (19 days), $400 a trade before commission (`4v,` lines):

| entry | exit | trades | in profit | sum | without the two best |
|---|---|---|---|---|---|
| as now (+7% over the POP) | as now (20% from +10%) | 12 / 16 | 83% / 88% | +$324 / +$1,310 | −$31 / +$353 |
| as now | steps from +10% (5, 10 from +15, 20 from +30) | 12 / 16 | 83% / 88% | +$421 / +$614 | +$103 / +$264 |
| as now | steps from the buy | 12 / 16 | 58% / 62% | +$356 / +$480 | +$38 / +$145 |
| the band's candle, its close + 5% | as now | 16 / 20 | 69% / 70% | +$26 / +$800 | −$155 / −$18 |
| the band's candle, its close + 5% | steps from the buy | 16 / 20 | 62% / 75% | +$138 / +$257 | +$52 / +$147 |
| the band's candle, its close | as now | 37 / 32 | 38% / 59% | −$502 / +$1,045 | −$728 / +$114 |

(+30% or +40% for the last step changes almost nothing.) The steps from +10% are better on the three real days and keep
the win rate, but on the larger file they sell the runners early (+$614 against +$1,310), as the flat 10% trail did;
the steps from the buy stop out many trades that would have won (the win rate falls to 60%). The band's candle + 5% is
far better than its close and still behind the entry as now. The entry and the exit as set stay.

**What the band said at the POP** (section 4w; 12-02, with BB(20, 2) on BIAF, LAES, LICN and OMH: "how can we improve
it?"). Readings known at the POP candle's close, each split under the entry and exit as set; every yellow POP in the
ranges, the three real days (28 trades with readings) / `all.csv` (40), $400 a trade before commission:

| at the POP | real days: trades, in profit, sum | 19 days: trades, in profit, sum |
|---|---|---|
| the upper line rising over the 5 candles before | 25, 48%, −$66 | 34, 62%, +$1,566 |
| …not rising | 3, 67%, −$3 | 6, 50%, −$77 |
| the POP candle 5%+ over the upper line (a spike) | 5, 60%, −$1 | 10, 60%, +$435 |
| …0–5% over it | 20, 40%, −$94 | 22, 59%, +$1,144 |
| the band narrow before (under 6.8%) | 16, 44%, −$266 | 15, 60%, +$1,309 |
| …6.8–9.6% | 6, 67%, +$220 | 12, 75%, +$315 |
| …wide (over 9.6%) | 6, 50%, −$23 | 13, 46%, −$135 |

Most POPs come with the band already rising, so that reading has little to split; the spike and the narrow band point
opposite ways on the two sets. Only a band wide before the pop is worse on both, which is the bridge's band limit
(`auto.maxBandWidthPct` 9.6, off since 11-30); under the two conditions it would take out 0 / 1 trade. What the charts
show (a pop that rides the upper line as the band opens, against one that spikes and falls back inside) happens after
the POP, and the waiting buy +7% is what reads it: LICN's POP (1.67, 11-30) and LAES's (2.13) never reached their buys
in the five minutes, so the rule as set did not trade them, where the band's close bought both.

**Why 4v came out so, and other steps** (section 4x; 12-02: "what was the cause of this … Maybe we should change trail
steps?"). Trade by trade on the POPs as set:

- *The band's candle + 5%* buys other stocks and other prices. It adds POPs that never went 7% over their price (AMOD,
  BNAI, LNKS, PMVP, LAES, OMH, PRFX: four of the seven stopped at −10.9%, bought only 1–4% over the POP), misses some the
  waiting buy takes (STEM +17.9%; also BIAF and ICMB, both −10.9%), and on a stock both take often buys far higher: SLGL
  at 128.4 (+38% over the POP) for +38.6% against 99.51 for +70.8%; CRIS +19% over (+7.6% against +16.8%); NWGL and GP
  a few % higher and stopped where the waiting buy rode on (+1.7% against +51.2%; −10.9% against +1.7%).
- *The steps from +10%* help the trades that go +13–34% and come back to the buy before the 20% trail has lifted the stop
  over it (BBCI, GLXG, XCUR, FCUV, both MNDRs, JEM: "stop at the entry", +1.7%, become +5% to +9%), which is the whole of
  their gain on the real days; on the larger file they cut the runners (PARA +168.5% → +7.9%, NWGL +51.2% → +7.5%, SMX
  +24.4% → +6.5%).

Twelve schedules, the entry as now; the POPs as set / every yellow POP in the ranges; the three real days and `all.csv`;
sum on $400 a trade before commission (without the two best in brackets): the trail as set, +$324 (−$31) and +$1,310
(+$353) / −$44 (−$399) and +$1,510 (+$377); **15% from +10%, 20% from +30%**, +$348 (−$7) and +$1,349 (+$392) / +$32
(−$323) and +$1,601 (+$467), the one schedule ahead of the trail as set on both sets and both pools, by a little; every
schedule with a 5–10% step early is well ahead on the real days and well behind on the larger file (5% from +10% and 20%
from +20%: +$422 and +$587 on the POPs as set).

**The BK on 2-minute candles** (`bk_tf_study.py`; 12-02: "is it possible measure/study our BK rules with 2min
timeframe?"). No real 2-minute alerts exist, so the script's POP and BACK at the touch (`pinesim.simulate_pop`: the volume
test, the band, the body) run on the helper's TWS 1-minute candles and on 2- and 3-minute candles built from them, the
same 262 stock-days (11-27, 11-30, 12-01; every stock the helper had decided a yellow POP on, so the universe leans to 1m
POPs), and the helper's BK rule is applied to each; the buy at the line and the exit (all at +7%, stop −5%) are played
out on the 1-minute candles either way. Dollars on $400 a trade before commission:

| | trades | in profit | avg | sum | without the two best | 11-27 / 11-30 / 12-01 |
|---|---|---|---|---|---|---|
| 1m, basis 15, pop 10% (the alert's), within 10 candles | 26 | 62% | +2.1% | +$216 | +$146 | +$47 / +$64 / +$105 |
| 2m, basis 15, pop 10%, within 10 candles (20 min) | 29 | 69% | +3.1% | +$359 | +$268 | +$104 / +$201 / +$54 |
| 2m, basis 15, pop 10%, within 5 candles (10 min) | 23 | 70% | +3.2% | +$297 | +$205 | +$100 / +$93 / +$104 |
| 2m, basis 20, pop 12% (the operator's chart), within 10 | 22 | 55% | +1.3% | +$118 | +$38 | +$8 / +$118 / −$9 |
| 3m, basis 15, pop 10%, within 10 candles (30 min) | 26 | 65% | +2.4% | +$249 | +$191 | +$116 / +$177 / −$44 |

Basis 20 with pop 10% (12-02: "if basis 20, pop 10%?"): 1m, 27 trades, 67%, +$252 (+$181 without the two best; +$23 /
+$177 / +$52); 2m within 10 candles, 25 trades, 68%, +$323 (+$230; +$53 / +$198 / +$72); 2m within 5, 20 trades, +$222.
The basis's length moves the days around without a clear winner; the pop of 12% in the script is what made the chart's
settings worse. The 1m replica finds every BK the helper itself would have bought on 12-01 (AMBR, INLF, MRKR, CODX, APUS, WKHS, RETO) among
its trades. 2m with the alert's own settings comes out ahead on two of the three days and behind on the third; the
chart's 20 / 12% is worse than both. Three days, a replica, 22–29 trades: a lead to follow, not a reason to switch.

**The POP on 2-minute candles** (`pop_tf_study.py`; 12-02: "can measure our POP rules as well, with 2min tf?"). The same
replica and stock-days as `bk_tf_study.py` (whose loader it uses), the helper's POP rule from the operator's file (a yellow
POP, ran ≥ 12%, ≥ $0.50, the three ranges, one a stock, five a range; the list's RVol rule not applied, the file has no list),
the buy stop +7% for 5 minutes from the POP candle's close and the exit as set (a quarter at +10%, stop −10% → entry at
+10%, trail 15% from +10% and 20% from +30%), played on 1-minute candles. $400 a trade before commission:

| | trades | in profit | avg | median | sum | without the two best | 11-27 / 11-30 / 12-01 |
|---|---|---|---|---|---|---|---|
| 1m, basis 15, pop 10% (the alert's) | 17 | 53% | +5.4% | +1.2% | +$368 | −$168 | −$63 / +$277 / +$154 |
| 2m, basis 15, pop 10% | 20 | 60% | +3.4% | +1.8% | +$273 | −$127 | +$28 / +$47 / +$198 |
| 2m, basis 20, pop 10% | 24 | 54% | +1.8% | +1.2% | +$168 | −$231 | +$21 / −$36 / +$183 |
| 2m, basis 20, pop 12% (the chart's) | 26 | 62% | +3.0% | +1.8% | +$311 | −$88 | +$28 / +$50 / +$233 |
| 2m, basis 15, pop 12% | 24 | 62% | +3.5% | +1.8% | +$331 | −$68 | +$28 / +$55 / +$249 |
| 3m, basis 15, pop 10% | 23 | 61% | +4.7% | +2.7% | +$436 | +$12 | −$11 / +$157 / +$290 |
| 1m, basis 20, pop 10% | 17 | 53% | +1.8% | +1.2% | +$120 | −$226 | −$19 / +$233 / −$94 |

1m and 2m (basis 15, pop 10%) share 13 trades; on those the 1m made +$436 and the 2m +$350, because the 2m POP closes a
minute later and higher on the same move (SLGL 11-30: bought 99.51 on 1m, 130.80 on 2m). The rest is which stocks each
takes: four only on 1m (−$68: three stops and MNDR +15.8%), seven only on 2m (−$78: four stops). The 3m comes out ahead
(+$12 without the two best, the one row above zero) on 13 trades of its own (APUS +24%, PRFX +11.6%, OMH +7% among them),
while on the 10 it shares with 1m it made +$394 against +$562. The faster candle buys the same move earlier; the slower ones
pick other stocks, and with 17–26 trades on three days that difference is not yet a result. Nothing here says the POP
should leave 1 minute.

**The BK on 3-minute candles, bought when its candle closes above the basis** (`bk_close_study.py`; 12-02: "for BKs, what
if 3m, basis 15, pop 10% and for any BK, enter only if the candle closes above basis? For top gainers, if I measure this
manually, it works very well", with JEM 12-01 on the 3m chart). The same replica and stock-days; the 3m replica's POPs and
BKs on JEM fall where the operator's chart draws them. "Any BK" = gray POPs too and no band limit (on 3m nearly every POP
after a stock's first is gray: the volume test compares against 3m candles of a stock already moving; JEM's bands were
15–38% wide), the rest of the helper's BK rule kept, and a stock may trade again after its last trade ended. "Close > basis":
the BK's 3m candle closes above that candle's basis, bought with a limit at that close + 0.5% for the next minute. Exits on
1m candles: the BK's (+7% all, stop −5%) or the POP's as set (a quarter at +10%, stop −10% → entry at +10%, trail 15% / 20%
from +30%). $400 a trade before commission:

| | trades | in profit | avg | sum | without the two best | 11-27 / 11-30 / 12-01 |
|---|---|---|---|---|---|---|
| 1m, the helper's BKs, at the line, +7/−5 (as now) | 26 | 62% | +2.1% | +$216 | +$146 | +$47 / +$64 / +$105 |
| 3m, the helper's BKs, close > basis, POP's exit | 20 | 60% | +1.4% | +$113 | −$16 | +$14 / −$39 / +$138 |
| 3m, any BK, at the line, +7/−5 | 33 | 67% | +2.6% | +$348 | +$287 | +$97 / +$204 / +$47 |
| 3m, any BK, at the line, POP's exit | 32 | 72% | +4.1% | +$529 | +$107 | +$539 / +$8 / −$18 |
| 3m, any BK, close > basis, +7/−5 | 26 | 65% | +2.4% | +$251 | +$189 | −$11 / +$231 / +$30 |
| **3m, any BK, close > basis, POP's exit** | 26 | 85% | +10.5% | +$1,088 | +$551 | +$351 / +$261 / +$476 |
| 1m, any BK, close > basis, POP's exit | 31 | 61% | +3.1% | +$379 | −$74 | −$72 / −$54 / +$505 |
| 3m, any BK, close > basis, POP's exit, no five-a-range cap | 42 | 69% | +6.6% | +$1,110 | +$572 | +$345 / +$212 / +$553 |

The asked rule wins only with all three parts: the 3-minute candle, any BK, and the POP's exit. With the BK's +7/−5 the
close above the basis is no better than the line (it confirms the bounce at a worse price); the POP's exit after a buy at
the line is one day's result; on 1m the same rule loses without its two best. Of the best row's 26 trades 4 hit the −10%
stop, 7 ended at the entry after the quarter sold (+1.7%), and 8 were still open when the file ended (valued at its last
candle: the trail holds for hours). JEM's two BKs at 12:39 and 14:54 New York (+25.5%, +8.3%) are left out of the main
rows by the five a range (the 09:30–16:00 range had its five by 10:45); a rule on the day's gain at the buy (high so far
against the day before's close) does not sort them: day ≥ +30% / +50% / +100%: 12 / 9 / 4 trades, +$199 / +$161 / +$131
with the POP's exit (11-27 has no close before it). Three days, a replica, 26 trades: the strongest BK result so far, and
the first to be positive on every day without its two best, but not yet a measured edge.

**Both channels by the alert's timeframe** (`tf_switch_study.py`; 12-02: "we can't add 3rd tv alert, our subscription
doesn't allow it. Maybe we measure our POPs with 3min as well? Or, worse case, … if BK is better drop the POP from
helper?"). The POP channel as `pop_tf_study.py` plays it and the BK channel as `bk_close_study.py`, side by side with their
own counts, as the helper runs them. $400 a trade before commission:

| | trades | in profit | sum | without the two best | 11-27 / 11-30 / 12-01 |
|---|---|---|---|---|---|
| POP 3m, the helper's rule (yellow, ran ≥ 12%) | 23 | 61% | +$436 | +$12 | −$11 / +$157 / +$290 |
| POP 3m, gray POPs too | 28 | 46% | +$208 | −$216 | −$141 / +$103 / +$246 |
| now: the 1m alert, POP + BK | 43 | 58% | +$584 | +$48 | −$16 / +$341 / +$259 |
| **the alert on 3m: POP (yellow) + the new BK** | 49 | 73% | +$1,524 | +$887 | +$341 / +$417 / +$766 |
| the alert on 3m: the new BK only | 26 | 85% | +$1,088 | +$551 | +$351 / +$261 / +$476 |
| 1m POP + 3m BK (a script building 3m candles in the 1m alert) | 43 | 72% | +$1,456 | +$855 | +$289 / +$537 / +$630 |

The 3m POP adds to the new BK rather than costing it, so moving the 1-minute alert to 3 minutes with both channels beats
dropping the POP; gray POPs do not belong in the POP channel. Keeping the 1m POP and building the 3m BK inside the 1m
alert comes out about the same as moving the whole alert, at the cost of a second POP engine in the script.

The basis (12-02, with the alert on 3m: "Another measurement, same BK rules, only 12% basis instead of 15%"; read as the
basis's length, which the POP and the BACK share; the pop's size beside it; 276 stock-days, three days, $400 a trade):

| 3m alert | BK trades / in profit / sum / without the two best | POP sum / without the two best | both | 11-27 / 11-30 / 12-01 (both) |
|---|---|---|---|---|
| basis 15, pop 10% (as set) | 26 / 85% / +$1,088 / +$551 | +$436 / +$12 | +$1,524 | +$341 / +$417 / +$766 |
| basis 12, pop 10% | 29 / 76% / +$1,251 / +$701 | +$392 / −$32 | +$1,643 | +$348 / +$469 / +$827 |
| basis 15, pop 12% | 23 / 65% / +$444 / +$109 | +$367 / −$56 | +$812 | −$25 / +$235 / +$601 |
| basis 12, pop 12% | 25 / 64% / +$750 / +$298 | +$356 / −$68 | +$1,107 | +$34 / +$343 / +$729 |

Basis 12 and 15 share 18 BKs, the same trades to the cent (+$974). The rest is 11 BKs only with 12 (+$277: RETO +58%
and JEM +51%, the other nine −$160 with five stops) against 8 only with 15 (+$114); so the lead of the shorter basis is two
runners and its win rate is lower, and its POPs are a little worse. A pop of 12% costs the BK more than half. Kept: basis
15, pop 10%.

**The 3m BK by its distance to the VWAP lines** (`bk_vwap_study.py`; 12-02, the operator testing on charts: "our new rule
for the BK enter works even better if there is vwap line (any vwap, session, monthly, yearly) is near. Too many BKs failed
if vwap is too far, even if they closed over basis"; "let's just measure for now"). The BKs of `bk_close_study.py` as
built, on a frozen copy of the helper's candles (351 stock-days, 11-27 / 11-30 / 12-01); each BK's close against the
session, month and year VWAP at its candle's close. The session line from TWS's candles (hlc3 × volume from 04:00) is
TradingView's within 0.3% (median, 849 real alerts); the month and year lines need earlier days, and built from TWS's day
before plus Yahoo's daily candles they were off (median 0.7% and 5%, the year line up to 36%), so where a stock-day has two
or more real POP / BACK alerts the earlier days' sums are fitted to TradingView's own `mVWAP` / `yVWAP` in them (left-out
check: median 0.1% / 0.04%, 96% within 2%). $400 a trade before commission:

| | trades | in profit | sum | without the two best |
|---|---|---|---|---|
| all (as built) | 28 | 79% | +$951 | +$413 |
| nearest line 0–2% away | 13 | 69% | +$460 | +$115 |
| nearest line 2–5% away | 10 | 90% | +$479 | +$99 |
| nearest line over 5% away | 5 | 80% | +$12 | |
| the close under the session line | 15 | 87% | +$787 | +$343 |
| the close 0–5% over the session line | 10 | 70% | +$194 | −$52 |
| the close under the month line | 17 | 88% | +$958 | +$421 |
| the close 0–5% over the month line | 6 | 50% | −$71 | −$103 |

As a rule asked before the five a range, no cut beats taking them all: a line within 3% +$327, within 5% +$852, within 8%
+$909, a line under the close within 5% +$383, the close under the month line +$872 (23 trades), under the session line
+$708. The far BKs are few and about flat (one of the five lost, TWG 11-27, −10.9%); five of the six losers had a line
within about 2%, four of them closing just over it (NMTC, CALC, BNAI, LNKS). So on these three days distance does not sort
the BK and the side of the line does, the other way from a line under the close as support; 28 trades are too few to build
either. The real 3m BACK alerts carry the three lines (`sVWAP` / `mVWAP` / `yVWAP`, stored in tier_events), so this can be
graded on them.

The operator's examples were after-hours BKs far under the lines (FCHL, BOXL 12-01). `--all-hours`: every BK from 04:00 to
20:00, no five a range, by the session line. In the ranges, 46 BKs, +$1,044; only 3 closed over 10% under the session line
(+$109), and 7 that closed over 10% over it made +$26. Outside them (05:00–07:00, 16:00–20:00), 12 BKs, +$49; the two that
closed over 20% under the session line both lost (−$77), as in the operator's examples, which the helper does not trade
(outside its hours; FCHL also under the $0.50 floor).

**"At most 5 buys waiting" against "place every POP, count the fills"** (`pop_waiting_study.py`; 12-02, the first 3m
morning, BYAH skipped for a slot: "Isn't it better to apply any matched one but count only which gets filled first?").
The POP replica of `pop_tf_study.py` (which counted fills only, so its numbers were already the operator's way) replayed
minute by minute under the helper's counting: a buy waits 5 minutes or until it fills, at most N wait at once, a range's
5th fill cancels its other waiting buys. Frozen candles, 351 stock-days, $400 a trade:

| | 1m: trades / sum / without the two best / POPs skipped for a slot | 3m: the same |
|---|---|---|
| at most 5 waiting (as set) | 16 / +$59 / −$274 / 6 | 20 / +$247 / −$176 / 12 |
| at most 10 waiting | 17 / +$368 / −$168 / 0 | 24 / +$392 / −$32 / 0 |
| no limit | the same as 10 | the same as 10 |

POPs come in bunches at a candle's close (up to 7 at once on 1m, 10 on 3m), and the slots go to the first of a bunch. The
limit cost JEM 12-01 on 1m (its first POP at 14:02 Tashkent skipped; bought at a later POP, +1.7% against +63.3%) and
MNDR 11-30 (+15.8%); on 3m MNDR, OMH and STEM, and LGHL bought at a worse POP, against WFF (−10.9%) avoided. Ten waiting
was never reached, and no range had a second fill in the minute of its 5th (no overshoot). In the helper's own Watch-only
log the limit stopped one POP on 12-01 (1m) and one in the first three minutes of the 3m alert (BYAH, 12-02).

**Three ranges against one, 04:00–16:00** (`ranges_study.py`; 12-02, five BKs of the morning between 05:00 and 07:00:
"maybe, we should run it with only one range, from 14:00 to 02:00?"). Both 3m channels, frozen candles, $400 a trade.
By hour with no counts: POPs 04–05 +$355 (5), 05–07 none, 07–09:30 −$89 (7, 29% in profit), 09:30–16:00 +$126 (12); BKs
04–05 −$31 (2), 05–07 +$212 (5; −$13 without the two best), 07–09:30 +$503 (13), 09:30–16:00 +$573 (31). As the helper
would run them: three ranges of 5 trades, both channels 52 trades +$1,343 (+$706 without the two best); one range of 15
trades 62 trades +$1,375 (+$738), the BK at 68% in profit against 79%; one range of 5 trades (its budget left at $2,000)
30 trades +$856. One range is the same result if its budget is the three ranges' together, and worse if it is not.

**The BK without the green-POP rule** (`bk_close_study.candidates(green=False)`; 12-02: "there was a one rule for BK, the
POP must be green, what if we remove it?"). Frozen candles, $400 a trade. 3m: green only 28 trades, 79%, +$951 (+$413
without the two best); any colour 29 trades, 76%, +$734 (+$290): the red-POP BKs are few (4 in three days with no cap,
−$34) and take range places from better ones (11-30: +$261 → +$37). 1m: green only +$389; any colour +$161; the red-POP
BKs 7 trades, 29% in profit, −$122. Kept. The day's two skipped for it on the 3m alert, on Yahoo's candles at 17:20
Tashkent: DDC (14:15) −5.0% and AIXI (17:18) +11.5%, both still open.

**The price floor** (`floor_study.py`; 12-02: "and, what about floor $0.5?"). Both 3m channels at several floors, frozen
candles, $400 a trade, before and after an estimate of IB's commission (IBKR Pro Fixed assumed: $0.005 a share, $1 to 1%
of the order's value an order; the buy and one or two sells). Both channels, net: no floor +$975 (61 trades), $0.20
+$1,069, $0.30 +$1,175, **$0.50 (as set) +$1,159** (52), $0.75 +$1,061, $1.00 +$624 (42). By price with no floor: POPs
under $0.20 3 trades, −$53 net, none in profit after commission (2,000 shares at $0.20 pay the 1% cap, about 2% a round
trip); $0.20–0.50 POPs +$50 net (6, a third in profit), BKs +$89 (5). $0.30 and $0.50 are the same result; under $0.20
the commission takes the trade, and $1 cuts winners. Kept at $0.50.

**The POP's buy against its candle's upper wick and the ATR** (`pop_wick_study.py`; 12-03, the operator with OMH, BNGO and
LOBO 12-02, each POP candle's high above the +7% buy: "These are the pop loosers. We need to improve enter rules ... maybe
apply some indicators, such as ATR maybe, or ignore if POP candle high is above the candle where we're entering"). The POP
replica on the helper's TWS candles, 643 stock-days 11-27 → 12-02 (12-02 partly saved), the helper's rule and exit, $400:

| the buy | 3m: trades / in profit / sum / without the two best | 1m: the same |
|---|---|---|
| as set, +7% over the close | 35 / 57% / +$768 / +$145 | 22 / 50% / +$307 / −$229 |
| none when the POP's high is at or over that +7% | 23 / 57% / +$276 / −$132 | 15 / 40% / −$22 / −$324 |
| over the POP's high + 0.5% (at least +7%) | 28 / 61% / +$838 / +$251 | 20 / 45% / +$202 / −$287 |
| 1 ATR (14, the POP's candles) over the close | 46 / 54% / +$495 / +$11 | 47 / 47% / +$442 / −$223 |
| 2 ATR over the close | 38 / 63% / +$799 / +$192 | 39 / 49% / +$533 / −$112 |

Among the buys as set, a POP candle with an upper wick of 7% or more did better on average (3m 13 trades +$451; 1m 8,
+$286): some push through their wick and run, so skipping them costs; breaking over the high keeps them and avoids buying
inside the wick (the three losers of 12-02 never came back over their POP's high within 5 minutes). ATR 3–5% of the price
(3m 8 trades +$454, 1m 4 +$280) against under 3% (3m 27 +$315, 1m 17 +$3): a lead on few trades. On the helper's real POPs
of 12-01 (1m) and 12-02 (3m) with TWS candles (8 bought; 19 of 12-02's not saved yet): as set −$155, skipping the wick −$31
(4 trades), over the high −$75 (5; CHAI 12-01 broke its high and stopped). The replica and the real alerts disagree on
skipping; a rule waits for more real POPs, which need the POP candle's high in the alert.

**The POP bought on a break of its candle's high** (`pop_break_study.py`; 12-03: "after changing it to 3min tf, I think
it's almost impossible catch such moves ... buying above the POP candle high seems like a good opportunity to catch the
stock who has an intention to move higher ... measure it thoroughly (also, lower the 10% from basis rule maybe if needed)",
with AKAN, EZGO 12-02 and OMH 12-01). The POP replica on the helper's TWS candles (frozen copy, 643 stock-days, 11-27 →
12-02, 12-02 partly saved), the helper's rule, one trade a stock, five a range by the fills, the exit as set, $400. 3m, the
pop at 10% with the "ran ≥ 12%" rule (as set):

| the buy | trades | in profit | gross | without the two best | net | days in profit |
|---|---|---|---|---|---|---|
| as set: +7% over the close, 5 min | 35 | 57% | +$768 | +$145 | +$644 | 2 of 4 |
| over the POP's high + 0.5%, 5 min | 34 | 65% | +$971 | +$346 | +$842 | 3 of 4 |
| over the high + 0.5%, 15 min | 37 | 68% | +$1,146 | +$521 | +$1,009 | 4 of 4 |
| over the high + 1%, 15 min | 35 | 71% | +$1,161 | +$541 | +$1,029 | 4 of 4 |
| over the high + 2%, 15 min | 35 | 63% | +$839 | +$231 | +$711 | 4 of 4 |
| a 3m candle closes over the high (within 3), next 1m open | 28 | 32% | −$253 | −$646 | −$350 | 1 of 4 |

The same order at a pop of 8%, 7% and 5% (with the 12% rule: over the high + 1%, 15 min, +$1,185 / +$1,327 / +$1,193, all
four days in profit; without the 12% rule each entry earns less). On 1m the break also beats the +7% (pop 10%, + 1%,
15 min: +$689 against +$307) but a smaller pop does not help. Lowering the pop costs the 3m BK more than it gives the POP
(the same candles, the BK as built: pop 10% +$797, 8% +$612, 7% +$413, 5% +$546), and the setting is one for both. Buying
once a candle has closed over the high is too late. So: the buy stop 0.5–1% over the POP candle's high, good for 15
minutes, the pop left at 10% and the 12% rule kept; four days, about 35 trades — a lead, the first entry to be in profit
on every day.

**The break of the session's high on the day's top gainers** (`session_high_study.py`; 12-03: "For only top gainers of the
session, can we measure entering the breakouts of the session high", with EZGO 12-02 near 2.89 and 4.22 and TWG near 3.50
and 5.45). The helper's TWS candles, 769 stock-days 11-27 → 12-02 (frozen copy); the day's high from 04:00, a pullback of at
least P% from it and 3 minutes, then a buy stop over it; the day high's gain over the day before's close as the "top gainer"
test; the POP's exit; one trade of a stock at a time. It finds the operator's breaks (EZGO 2.86 at 19:13 Tashkent +14.3%,
4.20 at 20:05 −10.9%: the minute after the buy dipped over 10% before the run to 5.40; TWG 3.48 at 16:52, outside the
helper's hours, and 5.44 at 17:08 +9.5%). In the helper's hours, the stop 0.5% over the high:

| | pullback ≥ 10% | ≥ 20% | ≥ 30% |
|---|---|---|---|
| any gain | 179 trades, +$303, −$312 net | 52, −$146 | 22, −$363 |
| day high ≥ +50% | 54, −$136 | 29, −$47 | 14, −$276 |
| day high ≥ +100% | 27, −$62 | 19, +$33, −$19 net | 10, −$168 |

Over the high + 2% with the first stop at −5% (the one corner above zero): day high ≥ +50%, pullback ≥ 20%, 19 trades, 42%
in profit, +$200 (+$151 net, all four days), but −$18 without its two best, and every filter of that kind is below zero
without its two best. The deeper the pullback, the worse; the top gainers are the least bad. No entry of this kind earns
on its own on these four days.

**The POP bought over its high: the trail and the band** (`pop_break_exit_study.py`; 12-03, after LICN, bought 1.74 over
its POP's high and sold 20% under its top near 3.25 while the price went on: "How to fix this trail problem? Also, should
we really apply bb width filter even after we changed POPs entry rule?"). The new entry as built (3m, pop 10%, the 12%
rule, 1% over the POP candle's high for 15 minutes), frozen candles 11-27 → 12-02, 192 POPs, 42 trades, $400:

| the exit | gross | without the two best | net | days in profit |
|---|---|---|---|---|
| as set: 1/4 at +10%; trail 15% from +10%, 20% from +30% | +$1,060 | +$440 | +$907 | 3 of 4 |
| trail 15% from +10%, 10% from +50% | +$1,086 | +$540 | +$933 | 4 of 4 |
| trail 15% from +10%, 10% from +30% | +$1,055 | +$508 | +$902 | 3 of 4 |
| trail 10% from +10%, 15% from +30% | +$1,045 | +$488 | +$892 | 4 of 4 |
| trail 10% flat | +$1,030 | +$483 | +$877 | 4 of 4 |
| trail 20% flat | +$973 | +$353 | +$820 | 3 of 4 |
| 1/4 at +10% and at +30%; trail 15% / 20% | +$965 | +$486 | +$812 | 4 of 4 |
| 1/4 at +10%, +30% and +50%; trail 15% / 20% | +$878 | +$498 | +$725 | 4 of 4 |

The trail changes little: every schedule from 10% to 15% is within $60 of the one as set, a tighter trail once the trade is
up 50% the best by a little (and LICN's rest sold near 2.93 rather than 2.60); selling more at fixed gains earns less.
The band, under the exit as set: 0–6% 18 trades +$829, 6–9.6% 15 +$261, 9.6–15% 7 +$7, 15–25% 2 −$37; the wide ones
(over 9.6%) 16 trades on their own, −$82. As a rule the 9.6% limit gives +$989 against +$1,060 with none (a 15% limit
+$1,051): with the entry over the high the wide bands are about even, not losers, so the limit stays off (LICN 12-03, an
orange POP, was the morning's best trade).
Where the 10% trail starts (12-03, "can you measure 10% once up 40% instead of 50%?"; 15% from +10% before it): from +30%
+$1,055 (+$508 without the two best), +40% +$1,113 (+$566), +50% +$1,086 (+$540), +60% +$1,064 (+$517); 40% to 60% all four
days in profit; the differences are within a trade or two.

**The first live account: which channel, and how to split $1,500 a day** (`live_start_study.py`; 12-03, a real account of
$1,500–1,600 later: "keep POP and BK separately, with one big range and 1500 daily total with $100 for each trade, for each
channel ... keep only one channel (better one)"). Both channels as built (POP over its high with its trail, the 3m BK with
its own), each alone, frozen candles 11-27 → 12-02; net after IBKR Pro Fixed ($1 an order at least, 1% of it at most):

| plan ($1,500 a day) | POP trades | POP net | without its two best | BK trades | BK net | without its two best |
|---|---|---|---|---|---|---|
| one range 04:00–16:00, 15 a day, $100 | 52 | +$152 (3 of 4 days) | +$19 | 53 | +$80 (3 of 4) | −$50 |
| three ranges × 5, $100 | 42 | +$202 (3 of 4) | +$69 | 39 | +$146 (4 of 4) | +$16 |
| one range, 10 a day, $150 | 38 | +$262 (3 of 4) | +$62 | 38 | +$150 (3 of 4) | −$46 |
| one range, 7 a day, $200 | 28 | +$297 (3 of 4) | +$29 | 28 | +$265 (2 of 4) | +$3 |
| one range, 5 a day, $300 | 20 | +$592 (4 of 4) | +$188 | 20 | +$212 (2 of 4) | −$161 |

At $100 a trade the commissions are about $2 a trade, 2% of it: a third of the POP's gross (+$287 → +$202) and a third of
the BK's, and the trades in profit after them fall to 45%. The POP is ahead of the BK in every plan. One range with 15 a
day is the worst split for both: it adds 05:00–07:00, where the POP lost (6 trades, one in profit) and the BK was even.
With no counts at all, at $100, the POP's net by hour is +$153 for 04:00–05:00 (7 trades), −$32 for 05:00–07:00, −$15 for
07:00–09:30, −$79 for 09:30–16:00; the BK's −$11, −$1, +$107, +$79. So fewer, bigger trades take the day's first POPs
(04:00–05:00 and early 07:00) and pay 1% in commissions rather than 2%: five at $300 is the best split, with the same
worst day as fifteen at $100 (every trade stopped: about −$165). Four days and 20 trades, two of them (JEM 12-01 +81%,
GLAS +56%) two-thirds of the profit: a direction, not a number. The replica holds trades open past 20:00 (POP 4 of 52 at
$100, BK 12 of 53), which on a cash account hold the next day's cash.

**The POP's first stop under a VWAP line** (`pop_vwap_stop_study.py`; 12-03, after PAVS on the first paper morning of the
live plan, bought 3.35 and stopped at 2.90 three minutes later: "if the lowest vwap-1% is under the entry point but above our
default -10% stp, place that stp below that vwap-1%, otherwise use the default one (or maybe, vwap-2%)"). The POPs as built,
one range 04:00–16:00, frozen candles 11-27 → 12-02, the three lines at the buy as `bk_vwap_study.py` builds them (month and
year fitted to TradingView's values in the real alerts, `--real` an export of 11-27 → 12-03), $300 a trade, net after the
commission estimate:

| the first stop | every fill: 71 trades, net | without the two best | the live plan (5 a day): 20 trades, net |
|---|---|---|---|
| as set: 10% under the buy | +$301 (3 of 4 days) | −$103 | +$592 (4 of 4) |
| the lowest line − 1% (when between) | +$311 | −$93 | +$605 |
| the lowest line − 2% | +$303 | −$101 | +$603 |
| the nearest line under the buy − 1% | +$397 | −$7 | +$642 |
| the nearest line under the buy − 2% | +$366 | −$39 | +$632 |

The lowest line is nearly always far away (for 51 of the 71 buys more than 10% under it: a month or year line from a
lower price), so that rule sets the stop on 15 buys and changes almost nothing. The nearest line under the buy sets it on 31
and changes 11 results: 9 losers stopped sooner (−11% → −2% to −10%), 2 made worse (WFF 11-30 a small winner stopped out at
−7%, GLE 12-02); no runner was touched; each of the four days the same or better; the average stopped trade −11.5% → −9.8%.
Small and spread over many trades, on four days of the replica.

**The POP by the stock's day at the alert** (`pop_day_study.py`; 12-03, after the first paper day of the live plan: the
losers PAVS, EHGO, PARA flat on the day with 100K–450K shares, the untraded gainers LICN +71% with 21.6M shares and QXL +117%
with 117M). The POPs as built, frozen candles 11-27 → 12-03 (the helper's TWS files of 12-03 read that night), 89 buys, the
day's change at the alert (against the day before's close) and the dollars traded since 04:00. Every fill: day change under
10% 19 trades, 32% in profit, −$159; 10–20% 37, +$213; 20–50% 28, −$69; 50% and over 5, +$91. As rules for the live plan
(5 a day, +$486 as now): day change ≥ 10% +$307, ≥ 20% +$86, ≥ 30% +$84; $1M traded ≥ +$29, $2M +$30; both together
+$44–64. Every rule costs: the best POPs are the start of the move (JEM 12-01 +16% on the day and $90K traded at its alert,
+81%; GLAS +7% and $170K, +56%; MNDR +9%, +26%; LICN 12-03 +21% and $90K, +35%), and a top gainer's volume and change come
after. Not a rule. The RVol at the alert (the operator: "also, their rvols are too different"; Finviz showed 0.24–0.93
for the losers, 21 and 3,044 for the gainers, at the day's end) sorts no better: the shares traded since 04:00 against an
average day of the 20 sessions before, every fill: under 0.25x 52 trades +$200, 0.25–1x 21 +$99, 1–3x 7 −$130, 3–10x 4
−$112, 10x and over 5 +$19; as rules for the live plan ≥ 0.5x −$190, ≥ 1x −$86, ≥ 3x −$72 (as now +$486). The winners had
little traded at their alert (MNDR 0.07x, JEM 0.34x, GLAS 0.05x, LICN 12-03 0.01x): most POPs come at 04:00–05:00 New
York, before the day's volume. Against the day before's shares by the same clock time it is noise (3–10x −$261, 10x and
over −$71). Since 12-02 the script's RVol (`rvol1`, `rvol5`) comes empty in every 3-minute POP.

**Skipping a stock's first POP and buying its later ones, gray too, on the top gainers** (`pop_later_study.py`; 12-04: "what
if we skip the first POP and get later POPs even if they [gray], with the same current rules (also check volume
information, such as vol, rvol, avg.vol, before entering)? ... only top gainer if possible (maybe, A-, A, A+ setups)"). The
script's POPs on 3-minute candles, yellow and gray, numbered within the stock's day; frozen candles 11-27 → 12-03 (428 POPs
the rule's candle side takes, 140 buys that would fill); the buy and the exit as set that day (1% over the POP candle's
high, all at +20%, the stop −10%), $300, net; the grade, the list and the list RVol 1m from the nearest real alert
(`--real`, an export of tier_events; a reading for 364 of the 428):

| which POPs | every fill | 5 a day |
|---|---|---|
| now: yellow POPs | 90 trades, +$72 | 25, +$454 (5 of 5 days) |
| later POPs only, yellow or gray | 46, 37% in profit, −$104 | 25, −$49 |
| later POPs only, gray | 29, 31%, −$227 | 20, −$230 |
| later POPs only, yellow | 21, +$169 | 18, +$185 |
| later POPs, grade A−/A/A+ at the alert | 21, 48%, +$208 (+$92 without the two best) | 17, +$69 |
| the first POP, grade A−/A/A+ | 14, 29%, −$228 (0 of 5 days) | 13, −$251 |
| later POPs, day change ≥ 30% by the candles | 23, −$135 | 21, −$251 |

On stocks already graded A−, A or A+ the later POP is the better one, and their first POP loses; gray POPs lose wherever
they are; the day's change is no stand-in for the grade. But the plan's own profit is elsewhere: of its 25 trades 13 are
on stocks off the Momentum list (+$374 of the +$454; 21 are a stock's first POP, 11 come at 04:00–05:00 New York, +$319),
5 on A-graded ones (+$8). As a second channel beside the plan (later yellow POPs on A-graded stocks it did not trade): 5
trades in the five days, +$100. The volume at the alert, on the 29 later POPs of top gainers (A-graded or +30% on the
day): the script's `vol` under 10x (the gray ones) 17 trades −$113, 10x and over 12 +$155; list RVol 1m 12,000% and over
4 +$138, under 19 +$22; shares so far 10x an average day and over 10 +$133, under 3x 17 −$114; the average day's dollars
sort nothing. The two rules there already (yellow, the list's RVol 1m) are the volume's use. Not built.

**Cutting a POP trade before its stop** (`pop_early_exit_study.py`; 12-04, with PAVS and EHGO of the day before, bought and
straight down to the stop: "we need to cut the loss as earlier as possible ... maybe checking the volume information, bb,
or macd, or rsi, or atr, or whatever will help to identify it, even if the stoploss is sitting at the -10%"). The plan's
trades as set that day (1% over the POP candle's high, all at +20%, the stop −10%), each replayed with one early exit:
a sign asked at each 1m or 3m close, sold at the next minute's open. From here on the sample is `--own`: only the
stock-days whose file is in that day's own folder (the stock had a real alert that day). A file also holds the trading day
before, and those stock-days (all of 11-27, and more of every day as the next day's files come) are of stocks picked by
what they did the day after; with them left out the plan as set is +$263 on four days (11-30 → 12-03; 3 in profit, +$147
without the two best), where the five days with them gave +$360 to +$454 as the files came in. On that sample the exit
before (a quarter at +10%, the stop to the entry, the trail) is +$398 and −$6 without its two best: the +20% exit is the
steadier one and gives up more of the total than first measured.

| the plan, 5 a day (20 trades: 10 reach +20%, 8 stopped) | net | every fill (79 trades) |
|---|---|---|
| as set: the stop −10% | +$263 | −$156 |
| the stop −7% / −5% | +$287 / +$344 | −$54 / −$19 |
| the stop 2 / 1.5 / 1 ATR(14, 3m) under the buy | +$359 / +$390 / +$349 | −$0 / +$33 / −$102 |
| 9 minutes after the buy, not over it | +$336 | −$161 |
| a 1m close back under the POP's high | +$167 | −$366 |
| a 3m close under the basis / the session VWAP | +$126 / — | −$537 / — |
| MACD line under its signal / histogram falling twice | +$132 / +$220 | −$571 / −$378 |
| RSI under 50 | +$181 | −$372 |
| a red 3m candle on twice the volume, in loss | +$271 | −$320 |

No sign of the chart's indicators is worth selling on: each sells some losers a few percent sooner (−5% in place of −11%)
and some winners before their +20%, and one winner sold is four such losers saved. The stopped trades fall too fast for a
3-minute reading: of 42, a quarter are at the stop within 2 minutes of the buy and half within 9 (their best gain first:
+3.5% at the median). The one family ahead in both sets is a tighter first stop, and it holds with the stop filling 3%
under its price (+$220 as set, +$287 at −5%, +$333 at 1.5 ATR); but it turns round when the low of the buy's own minute
is counted as after the buy (`--pess`: as set +$78, −7% +$35, −5% −$123, 1.5 ATR +$26). One-minute candles cannot say which
it is: the question is what the price does in the seconds after the buy. Not built; it needs finer candles of the bought
stocks, or the paper account's own fills.

**Up to a VWAP line, back to the Bollinger middle, and through** (`vwap_reject_study.py`; 12-04, EVRL of that morning,
bought by hand at 1.45 and up to 2.18, and INV of the day before on the 1m chart: "the stock move up towards to vwap (any
vwap), touches it and falls back to bollingerbands basis and bounces and rallies up by the bb upper row ... I see this
pattern too often ... How could we catch them?", then "this setup works well with top gainers"). On the 1m TWS candles
(own-day stock-days, 11-30 → 12-03), the session VWAP from them and the month's and year's as `bk_vwap_study.py` builds
them. Two things about the sample: the candle files are of stocks that had a POP that day, so a case before the stock was
in the helper's hands is a buy of a stock known to pop later (with every case counted the first rule "made" some +$2,800
in the four days): only the cases after the stock's first POP alert count (a yellow one before 12-02, any since); and a
file can hold the day after too, so each stock-day is cut to its own candles (the first runs, and the numbers first given
to the operator, counted some cases twice under two dates).

Rule 1, loose: a high within 0.5% of a line after five closes under it; within ten candles a low within 1% of the middle
(SMA 20) with no close 1% over the line or 2% under the middle; the first green close over the middle = the bounce, bought
at the next open. 378 bounces at $0.50 and over (95 a day). All at +20%, stop −10%: 169 trades, 42% in profit, +$17; the
stop under the pullback's low or riding the band (out at a close under the middle) lose over $1,000 each; the break of the
line itself −$304. The control, the same stocks bought at a random minute within half an hour of each bounce: +2.11% a
trade before commissions against the pattern's +0.70%. Not better on the top gainers (grade A−/A/A+: 52 trades, −$212).
The operator, on its QTEX and LGHL: "looks a bit different ... they usually go up towards the vwap, touches them (not
cross) and bounces" (those were whipsaws round a line a spike had just dragged along).

Rule 2 (`--rule 2`): the line has stood over the price for 30 candles and has not moved 1% in them; a high within 0.5% of
it on a candle that closes under it; then a pause of up to 8 candles that never closes over the line nor under the middle,
1.5–20% deep; the bounce = the first green candle of the pause that closes over the candle before's high. It finds EVRL
12-04 on Yahoo's candles with the alert's year line (touch 15:08, the bounce candle 15:13, through the line 15:16
Tashkent). 63 cases at $0.50 and over in the four days (16 a day), 25 with a bounce candle, 42 with a break of the line.

| rule 2 | trades | in profit | net |
|---|---|---|---|
| bought at the bounce candle inside the pause, +20% / −10% | 22 | 32% | −$142 |
| …, +10% / −5% ("if +10%/-5% ?", "at the bounce") | 23 | 30% | −$162 |
| …, +5% / −5%, +7% / −5%, +10% / −10% | 23 | 57%, 48%, 48% | −$21, −$27, −$50 |
| bought on the break of the line (a buy stop 0.2% over it), +20% / −10% | 38 | 39% | +$89 (2 of 4 days) |
| …, +10% / −5% | 41 | 24% | −$362 |
| the break, the day's change 30% and over, +20% / −10% | 17 | 59% | +$177 |
| the break, $50K and more traded a minute in the climb, +20% / −10% | 11 | 64% | +$144 |

Most pauses under a line do not end in a break of it, so the buy inside the pause loses with every target and stop; the
buy of the break itself is about even, and ahead on the day's gainers and on the busy stocks (the operator's "works well
with top gainers", and on GDHG of the list "it seems like its a lower volume stock": by the dollars traded a minute in the
ten candles up to the touch the break's trades are 13 under $5K or with an empty minute +$29, 9 at $5–20K +$13, 5 at
$20–50K −$96, 11 at $50K and over +$144). A 5% stop is inside these stocks' ordinary swings. Groups of 11 to 17 trades on
four days: a direction, not a rule. Not built.

The bounce a candle sooner (`--turn 3`; the operator, on BYAH 12-02 of the list, bounce 15:55 by the rule: "I think bounce
was at 15:53-54?"): the first green candle once a low of the pause has come within 3% of the middle, with no close over the
candle before's high asked. BYAH's is then 15:54 (bought 2.01; it ran to 2.19 at 16:00 and fell back to 1.89). 37 cases
with such a bounce; bought at the next open: +10% / −5% 31 trades, 45% in profit, −$27; +10% / −10% 30 trades, 60%, +$131
(each of the four days in profit); +5% / −5% 62%, +$25; +7% / −5% 56%, +$38; +20% / −10% −$53; on stocks up 30% and
over +10% / −5% is 6 trades, 5 in profit, +$95. The sooner buy is the better one, and about even to a little ahead.
The strong stocks (the operator, on VIVK 12-02 of the list, 8% up on the day and under its falling session VWAP: "also
seems like weaker stock"), the sooner bounce at +10% / −10%: the day's change 30% and over 6 trades, all 6 in profit,
+$142 (20% and over: 11 trades, 9 in profit, +$156); under 30%: 24 trades, half in profit, −$12. $20K and more a minute
11 trades +$92, under it 20 trades +$67 (at +10% / −5%: +$54 against −$101). A guess that did not hold: a month or year
line touched with the price over its session VWAP, 8 trades, 1 in profit, −$110, where the session line's own touches are
19 trades, 14 in profit, +$184. The day's gain is what marks the strong ones here. Six to eleven trades in four days.

**Built as an alert, 12-04** (script v57's TAP, `docs/vwap-setup.md` §23): rule 2 with `--turn 3`, weak under +20% on the
day or $20K a minute, sent from the 3-minute alert on 1-minute candles, for the operator's eyes (the helper does not trade
it). The script's replica (`../vwap-setup/pinesim.py` `simulate_tap`) finds exactly this study's bounces on the same
candles: 135 on 1,139 stock-days, line for line. Once real TAP rows have accumulated in `tier_events` (stage `tap`, weak
ones too), grade them like the POPs, and rerun this study on more candle days before anything is automated.

**Two limits moved after the first live hour (script v58, 12-04):** the operator's own EVRL chart had no mark (its year
line was falling 1.7% in the half hour before the touch, over the 1% limit) and POLA's mark came two minutes after the
touch, 2.8% over the middle, before the fall was over. Run with `detect2(flat_tol=…)` and `--turn`: the line's limit hardly
acts (1% → 30 trades, +$131; 2% → 31, +$95; 3% → 32, +$123; none → 33, +$89, all at +10% / −10%); with the line at 2%,
a low within 3% of the middle → 31 trades, 58%, +$95; 2% → 28, 64%, +$195, four days of four; 1.5% → 27, +$167; 1% → 25,
+$134; 0.5% → 21, +$108. A touch within 1% (for 0.5%) → 50 trades, +$5. The script's defaults are now 2% and 2%.

**The Percentage Volume Oscillator on the POP trades** (`pop_pvo_study.py`; 12-05, the operator with TradingView's PVO
(12 26 9) under VRAX's 3-minute chart of the day before: "What is this indicator, and can it help us improve our exit rules
(maybe enter rules as well)?"). The PVO is the MACD's arithmetic on volume: 100 × (EMA 12 − EMA 26 of volume) ÷ EMA 26, a
signal (EMA 9 of it) and their difference. It says how much is trading against the stock's own recent past, nothing about
direction. On `pop_early_exit_study.py`'s trades (the plan as the helper runs it, all at +20%, stop −10%), five days of the
helper's candles (11-30 → 12-04), their own day's files only, the PVO on 3-minute candles:

| As an exit (asked at a 3m close, sold at the next 1m open) | The plan, 25 trades | Every fill, 91 trades |
|---|---|---|
| as set, nothing else | **+$268** (4 days of 5) | **−$149** |
| the PVO line under its signal | +$202 | −$325 |
| …only while in loss | +$214 | −$503 |
| the PVO histogram falls two candles | +$127 | −$100 |
| the PVO under zero | +$155 | −$356 |
| a red candle with the PVO over its signal | +$184 | −$407 |
| a red candle with the PVO rising, in loss | +$274 | −$339 |

No sign beats the plain stop on both rows; each sells winners about as often as losers (the histogram's fall sold 30 of
the 49 stopped trades sooner, and 13 of the 28 that reached +20% as well). With the low of the buy's own minute counted
(`--pess`) the plan as set makes +$83 and every PVO exit less. The same answer as for the MACD, the RSI, the band and plain
volume before it.

As a condition of the buy it cannot sort the POPs, because a yellow POP is a volume surge by definition: at the POP candle
the PVO is high on every one (median +86), its histogram is never under zero and it was rising on 81 of 91, so "PVO over its
signal" or "rising" keeps every trade. By its size the fills do not line up (under 70: −$2.9 a trade; 70 to 90: +$10.4; 90
to 100: −$13.8; 100 and over: −$5.0), nor by the candle before the POP (quiet or already busy), and the plan with only the
upper half makes −$54, with the lower half +$146, against +$268 for every POP. Not built. The script already carries the
same information in a sharper form (`vol`, the POP's own surge reading, and the stock's RVol).

The operator's next question, with the PVO's timeframe set to 1 minute under the 3-minute chart: "what if we set PVO's
timeframe to 1min, and exit when it's histogram becomes red?" (section 3 of the same script; red = the histogram under
zero, asked at every one-minute close after the buy):

| Exit on the 1-minute PVO | The plan, 25 trades | Every fill, 91 trades |
|---|---|---|
| as set, nothing else | **+$268** | **−$149** |
| the histogram red | +$192 | −$284 |
| the histogram turns red (green first since the buy) | +$195 | −$283 |
| …turns red, only while in loss | +$239 | −$375 |
| red two candles running | +$189 | −$250 |

Worse on both rows. On one-minute candles the histogram goes red a couple of minutes after any surge, whichever way the
price goes next: "red" sold 29 of the 49 stopped trades sooner (at −2.7% for −10.9%) and 15 of the 28 that reached +20% as
well (at +1.6% for +20%), and the second costs more than the first saves. On 13 of the 91 fills it was red already at the
buy. Not built.

**The BK channel's "would buy" lines graded, beside the POPs of the same days** (`bk_grade_study.py <the helper's logs>
<its candles> [--list]`; 12-05, the operator: "are we logging the bk alerts?", then "yes, grade them and let's compare it
with POP trades"). Real alerts as the helper judged them (its `auto_back` lines with `would_place`, and the POP alerts it
let through its rules), replayed on its saved one-minute candles: a BK bought with the order of its line (a limit 0.5% over
the BACK's close, in the minute after the alert), a POP as it is bought now (a stop 1% over the POP candle's high, 15
minutes, one trade a stock a day); $300 a trade, net after commissions. The 3-minute alert's three days, 12-02 → 12-04:

| | Alerts | Bought | +20% / −10% (as set) | +10% / −10% | +7% / −5% |
|---|---|---|---|---|---|
| BK: every "would buy" line | 21 | 19 | 32%, **−$176** (−17 / −29 / −131) | 47%, −$116 | 53%, +$14 |
| BK: the first 5 that fill a day | 21 | 15 | 33%, −$155 | 47%, −$103 | 53%, +$14 |
| POP: every alert let through | 79 | 21 | 33%, −$64 | 43%, −$52 | 14%, −$327 |
| POP: the first 5 that fill a day (the plan) | 79 | 14 | 50%, **+$143** (+19 / +75 / +49) | 57%, +$92 | 21%, −$184 |

With the POP's exit the BK loses on each of the three days: a third of them reach +20% and the stop takes most of the
rest (five of the twelve stopped ones were up 7% first). With its own earlier exit (+7% / −5%) it wins a little more than
half and nets nothing after commissions. The POP is the other way round: it needs the large target (at +7% / −5% it loses
on every day) and its first fills of a day are the ones that pay. So nothing here says to switch the BK's buying on. Small
numbers (19 and 14 trades), and ten POP alerts of the days had no candle file yet (the helper was stopped on 12-04 before
it had read them; RETO and VRAX, two of that day's real trades, among them). The one-minute alert's BKs of 12-01 (8 lines:
+$110 at +20% / −10%) are another alert and are printed apart.

**Correction, 2026-12-06 (evening): four studies dated a POP alert on the wrong clock.** `band_break_study.py`,
`brk_alert_study.py`, `line_break_study.py` and `pop_cvd_study.py` (its table 1) count "after the stock's first POP alert
of the day" from `real_pops.csv`, and they dated each alert on the Tashkent clock, not New York's, so a POP from 14:00
New York on was put on the next day. Of the 742 stock-days, 72 whose first POP came that late were left out, and 125
were counted from the day's first minute because the stock had popped late the day before: a break before that day's
first POP was counted, which is the hindsight the rule is there to keep out. Found while building `first_line_study.py`
and fixed in the four scripts (`vwap_reject_study.py` and the POP studies never had it). **The sections from here down
to the white lines' keep their tables as first written; these are the corrected numbers; no conclusion
turns around:**

| | As written below | Corrected |
|---|---|---|
| `band_break_study.py`: breaks after the first POP, at $0.50 and over | 603 on 290 stock-days | 715 on 329 |
| …bought at the level, +20% / −10% | 200 trades, 48%, +$1,043 | 185 trades, 47%, **+$907** (+$409 with `--pess`) |
| …+10% / −10% | 220 trades, +$662 | 203 trades, +$525 |
| …bought at the close over the level on 1.5× volume | 179 trades, −$99 | 168 trades, −$289 |
| …a trade against the controls (any popped stock at a random minute / the pattern's stocks later) | +$5.21 against −$1.83 / −$1.22 | **+$4.90 against −$2.81 / −$1.17** |
| …kept over the band, stop at +10% | +$550 | +$558 (no better than +$907 as set: unchanged) |
| …the first 5 buys a day | 25 trades, 20%, −$457 | 25 trades, 32%, −$210 |
| …a pullback of 10 candles and more | 90 trades, 54%, +$1,029, 5/5 days | 80 trades, 50%, **+$725**, 5/5 days |
| …a pullback of 16 and more | 65 trades, 55%, +$794 | 58 trades, 50%, +$535 |
| with `--loose 5` (script v59's rule): every break | 684 (137 a day) | **798 (160 a day)**; 231 trades, 48%, +$1,277; a trade +$5.53 against −$2.81 |
| …the push 10%+ on 5×+ volume / and up 20%+ / and the pullback 10+ | 173 / 101 / 35 | 184 / 107 / 38 |
| `brk_alert_study.py`: announced (purple) alerts | 101 on 74 stock-days, 586 gray | **107 on 78, 694 gray** |
| …at the level, +20% / −10% | 80 trades, 46%, +$531 (−$118 with `--pess`) | 80 trades, 46%, **+$545**, 4/5 days (−$104) |
| …a minute later | 87 trades, −$19 | 86 trades, +$15 |
| …the first 5 a day, at the level | 25 trades, 40%, +$36 | 25 trades, 48%, **+$221**, 5/5 days (+$36 with `--pess`) |
| …the gray ones, at the level / a minute later | +$1,057 / −$571 | +$777 / −$675 |
| …with "pullback 10 candles+", at the level / a minute later | 26 trades, 58%, +$460 / +$334 | 27 trades, 56%, +$439 / +$299 (+$161 with `--pess`) |
| …sold at the alert candle's close, stop −20% | −$32 | +$8 |
| …on 10 / 15 / 30 / 60-minute candles, +20% / −10% | +$77 / −$3 / −$114 / +$17 | +$91 / +$31 / −$117 / +$17 (67 / 59 / 29 / 6 alerts) |
| …as the POP is set, 1% over the level, the first 5 fills a day | 24 trades, 46%, +$160 (+$67 `--pess`; kept over the band +$81) | 24 trades, 50%, **+$198** (+$105; +$118) |
| …every fill | 61 trades, +$292 (+$107; +$38) | 61 trades, +$292 (+$107; +$38) |
| …1% over the alert candle's high at its close, 5 a day / every fill | +$78 / +$194 | +$78 / +$125 (43 trades) |
| …with "pullback 10 candles+", 1% over the level, 5 a day / every fill | 21 trades, 57%, +$235 / 24 trades, +$317 | 22 trades, 55%, +$200 / 25 trades, +$282 (−$78 / +$3 with `--pess`) |
| `pop_cvd_study.py`, table 1: 3-minute candles after the first POP | 25,453; a red delta followed by +0.33% ten candles on | 23,092; +0.27% (the exits' tables read real POP alerts and are unchanged) |
| `line_break_study.py`, 10-minute lines after the first POP | 709 lines, 224 buys | 752 lines, 220 buys |
| …sold when the next line appears / a sell limit at it / its high (hindsight) | −$720 / +$492 / +$5,114 | **−$1,188 / +$58 / +$4,432** |
| …a trade against a random minute, sold when the next line appears | −$3.21 against −$4.67 | −$5.40 against −$4.92 (no better than random now) |
| …the breakout candle's close / a target +10% / +20% / +30% (stop −20%) | −$1,159 / +$394 / +$546 / +$760 | −$1,326 / +$29 / −$95 / +$156 |
| …trailing 5% / 8% / 12% | −$1,393 / −$1,906 / −$1,386 | −$1,423 / −$2,011 / −$1,765 |
| …the candle's close, stop −20%, on 3 / 10 / 15 / 30 / 60-minute candles | −$3,295 / −$1,159 / −$785 / −$475 / +$55 | −$3,161 / −$1,326 / −$1,086 / −$638 / −$2 |
| …the purple lines only (10-minute): lines, buys, sold when the next appears | 244 lines, 86 buys | 280 lines, 97 buys, −$1,150 (a sell limit at the next −$414) |

The purple BRK alert reads a little better than written (the plan's five a day is ahead on every day, still about even on
the hard count); the white lines read worse (a target that was +$546 is −$95, and the lines' buys no longer beat a
random minute).

**Through the Bollinger upper band, back to its basis, then a break of the first push's high** (`band_break_study.py
<the helper's candles> --pops <the real POP alerts> [--loose 5] [--pess] [--list]`; 12-05, the operator with four
3-minute charts of TWG and three that failed: "price rallies through bb upper row then pulls back to its basis (or
sometimes to vwap, if its between upper and basis rows) then rises up and breaks that upper row level, with higher volume
than previous candles ... works well with session's top movers"). On 3-minute candles with the chart's band (20, 2, an EMA
basis): the push = a close over the upper band, its high rising while the price stays away from the basis; the pullback =
a low within 1% of the basis (or of the session VWAP when that lies between the basis and the band); the level = the
push's high; the buy = a stop at the level, limit 1% over it. Five days of the helper's candles (11-30 → 12-04), their own
day's files, and only buys after the stock's first real POP alert of the day; $300 a trade, net after commissions.

| Bought at the level | Trades | In profit | Net | With the buy minute's low counted (`--pess`) |
|---|---|---|---|---|
| all at +20%, stop −10% (the plan's exit) | 200 | 48% | **+$1,043** (−135 / +388 / +428 / +461 / −100) | +$544 |
| all at +10%, stop −10% | 220 | 58% | +$662 | +$256 |
| +10% / −5% | 235 | 43% | −$124 | −$781 |
| +20%, the stop 1% under the pullback's low | 208 | 42% | +$538 | +$48 |
| bought at the 3m close over the level on 1.5× volume instead | 179 | 39% | −$99 | |

Controls, the plan's exit: any popped stock bought at a random minute after its first POP, −$1.83 a trade (37% in profit);
the pattern's own stocks 5 to 60 minutes after its buy, −$1.22; the pattern's buys, **+$5.21** (48%; +$2.71 with `--pess`).
So the break itself is worth something, where the VWAP touch (above) was not. The total stays positive with the tolerance
at 0.5% or 2%, the cancel 1.5% or 6% under the basis, an SMA basis, a wait of 120 candles (+$109 to +$798 with `--pess`).

What it is not, yet, is a plan for five trades a day: it buys about 40 times a day, and the **first five of a day lose**
(25 trades, 20% in profit, −$457; the first ten −$64). What sorts the buys:

| | Trades | In profit | Net | Days ahead |
|---|---|---|---|---|
| the pullback 1 to 3 candles long | 81 | 43% | −$24 | 3 of 5 |
| 4 to 15 candles | 97 | 43% | +$147 | 3 of 5 |
| **16 candles and more (48 minutes)** | 65 | 55% | **+$794** (+$516 `--pess`) | 5 of 5 |
| …the first five of those a day | 17 | 65% | +$284 (+$191 `--pess`) | 5 of 5 (4) |
| the breaking candle's volume under 1.5× the five before | 53 | 43% | −$105 | |
| …3× and more | 104 | 53% | +$933 | 5 of 5 |
| the candle before the break under 1× the five before it | 113 | 52% | +$835 | |
| …2× and more | 58 | 45% | +$70 | |
| up under 30% on the day at the break | 141 | 47% | +$361 ($2.6 a trade) | |
| up 30% to 100% | 54 | 48% | +$394 ($7.3) | |
| up 100% and more | 15 | 47% | +$161 ($10.7) | |

The long base is what pays (the operator's first chart, TWG 12-02: the push at 15:12 their time, the level 3.48, the break
at 16:52, is one of them). The volume is as they say, but it is the break's own volume: it cannot be waited for (the buy at
the close on volume loses), and before the break the quiet ones did better. A top mover is a little better per trade, on
few trades. The long-base five-a-day row moves between −$36 and +$207 across the settings above (16 to 20 trades): too few
to lean on. With `--loose 5` (a fall of 5% from the push's high counts as the pullback too: two of the operator's four
charts turn up before the basis) the picture is the same: 247 trades, +$1,467, long bases +$892 on every day, the first
five a day −$219; it then finds TWG's 23:00 break of 12-02 as well. Their three failed charts never break the push's high,
so the rule buys none of them. Not built: a replica on five days, and a buy at a breakout level is where real fills differ
most from a replica (the cap IB puts on a triggered limit, a spike that fails in the same second).

**Past +20% while the price is over the upper band** (`pop_run_exit_study.py . <candles> [--pess]` for the POP's trades,
`band_break_study.py`'s section "LEFT TO RUN" for the band break's; 12-05, the operator: "what if we check before exitting
at +20%, if it above the bb upper row keep running?"). When +20% trades, the level is held against the upper band (20, 2,
EMA basis, 3-minute candles) as the last finished candle left it: at or under it the shares are sold there as now; over it
they are kept, with a stop at +10% of the buy, until a 3-minute candle closes back under its upper band, and sold at the
next one-minute open. Five days, 11-30 → 12-04:

| | As set (all at +20%) | Kept while over the band, stop at +10% | …stop at the buy's price | …till a close under the basis, stop +10% |
|---|---|---|---|---|
| the POP plan, 25 trades | +$268 (+$152 without the best 2) | **+$596** (+$284) | +$607 (+$295) | +$519 (+$183) |
| …with the buy minute's low counted | +$83 | +$319 | +$331 | +$250 |
| every POP fill, 91 trades | −$149 (−$268) | +$116 (−$300) | +$21 (−$395) | −$58 (−$460) |
| the band break's buys, 200 trades | **+$1,043** (+$882) | +$550 (+$180) | +$553 (+$183) | +$491 (−$27) |

It helps the POP and hurts the band break. A POP is bought on the first candles of a move, and its +20% usually trades
inside the push: all 12 of the plan's trades that reached +20% were over the band there, 7 of them ended higher (+30%,
+49%, +41%, +56%, +50%, +36%, +20%) and 5 lower (+9%, +9%, +18%, +20%, +13%): +29% a trade for +20%. The band break is
bought at the top of an earlier push, and at +20% it is mostly near its end: 54 kept, 41 of them ended under +20%. Twelve
trades carry the POP's row, so it is a direction; and the helper has no candles or band of its own today (it would need
TWS's 3-minute candles kept up to date for each position). Not built.

**A wider first stop, and a nearer stop for a kept trade** (`pop_stop_width_study.py . <candles> [--pess]`; 12-05, the
operator: "what if we move stp loss to 15%, not 10%?"; both readings measured, same trades and days):

| The POP's first stop (all sold at +20%) | The plan, 25 trades | …the buy minute's low counted | Every fill, 91 trades |
|---|---|---|---|
| −10% (as set) | +$268, 52% in profit, 11 stopped | +$83 | −$149 |
| −12% | +$209 | +$111 | −$9 |
| **−15%** | +$285, 60%, 9 stopped | **+$285** | **+$172** |
| −20% | +$228 | +$228 | −$20 |

| A trade kept past +20% over the band | The plan | Every fill |
|---|---|---|
| first stop −10%, its stop then at +10% | +$596 | +$116 |
| first stop −10%, its stop then at +15% | +$437 | +$75 |
| first stop −15%, its stop then at +10% | +$613 (the same with the buy minute's low counted) | +$352 |

The stop of a kept trade at +15% is worse than at +10%: seven of the twelve kept trades then end under +20% (five at
+10%), because a push dips before it goes on. The first stop at −15% is the other way: about the same on the plan's 25
trades, clearly better on every fill, and it does not depend on which came first in the buy's own minute (the −10% stop
loses $185 of its $268 to that assumption; the −15% none). Two stops fewer in 25 trades, each costing half as much again
(about $48 for $33 on $300), and the worst day −$142 for −$83. Earlier the tighter stops were the ones that flipped under
that assumption (pop_early_exit_study.py); this is the same finding from the other side. Five days, 25 trades. Not changed.

**The first push's strength, and how many breaks an alert would send** (`band_break_study.py`, its last two tables;
12-06, the operator, on a 3-minute chart of SXTP whose push was one small candle over a flat band: "such setups shouldn't
be counted as breakout, their first move by bb upper row is too weak. Proper moves is twg example, upper row candles also
with higher volume"). The push = the candles from the first close over the band to the candle of the push's high; its
size = the close before it → its high; its volume = its biggest candle against the average of the 20 candles before it.
Same five days, `--loose 5`, the buy at the level with +20% / −10%:

| The first push | Trades | In profit | Net | Days ahead |
|---|---|---|---|---|
| under 5% | 72 | 57% | +$742 | 4/5 |
| 5% to 10% | 66 | 45% | +$99 | 3/5 |
| 10% to 20% | 104 | 42% | −$7 | 3/5 |
| 20% and more | 63 | 51% | +$636 | 5/5 |
| its biggest candle under 2x the 20 before | 55 | 55% | +$559 | 4/5 |
| 2x to 5x | 65 | 42% | +$194 | 3/5 |
| 5x to 10x | 47 | 60% | +$490 | 5/5 |
| 10x and more | 126 | 44% | +$296 | 3/5 |
| **10%+ on 5x+ (the operator's "proper" push)** | 124 | 47% | +$567 | 4/5 |
| the rest | 152 | 51% | +$883 | 4/5 |

So on these days a strong first push did **not** make the later break better: the weak pushes did as well. What the
test does is cut the count, which is what an alert for the eyes needs:

| Breaks (each would be an alert) | In 5 days | A day | The buy on them |
|---|---|---|---|
| every break | 684 | 137 | 247 trades, +$1,467 |
| the push 10%+ on 5x+ volume | 173 | 35 | 124 trades, +$567 |
| …and the stock up 20%+ on the day (the level against the prior close) | 101 | 20 | 80 trades, 46%, +$531 (3/5 days) |
| …and the pullback 10 candles and more | 35 | 7 | 26 trades, 58%, +6.7% a trade, +$460 (5/5 days) |
| the pullback 10 candles and more (any push, any stock) | 266 | 53 | 91 trades, 55%, +$1,060 (5/5 days) |

SXTP's pushes on those days were candles of a few hundred shares on a flat band (0–3%, $0K traded); TWG's were 12% to
55% on 12 to 1,400 times the volume. The alert (script v59, `docs/vwap-setup.md` §24) calls a break weak when the push is
under 10%, its volume under 5x, or the stock under +20% on the day: the operator's definition of the pattern, about 20
alerts a day. The pullback's length is an input there, off by default; 10 candles is what did best here. One week.
The script's replica (`pinesim.simulate_brk`) finds 1,301 of the study's 1,307 breaks on these candles; the other six
come from where the band's EMA starts.

**The BRK alert as script v59 sends it** (`brk_alert_study.py <candles> --pops <real_pops.csv> [--pess] [--list]`; 12-06,
the operator, with v59 pasted: "measure this new breakout with new rules"). The alerts are the script's own
(`pinesim.simulate_brk`), announced = not weak (push 10%+, 5x+ volume, up 20%+ on the day) and one of the stock's first
three of the day: **101 in the five days, 20 a day, on 74 stock-days** (586 more are gray). Bought two ways: a buy stop
resting at the level (it fills as the alert fires), or the next one-minute candle's open (a person who sees the alert,
then buys). $300 a trade, net:

| | Trades | In profit | Net, +20% / −10% | …the buy minute's low counted | +10% / −10% | Kept over the band |
|---|---|---|---|---|---|---|
| announced, at the level | 80 | 46% | +$531 (3/5 days) | −$118 | +$323 | +$231 |
| announced, a minute later | 87 | 40% | −$19 (2/5) | −$19 | −$62 | −$252 |
| announced, the first 5 buys of a day | 25 | 40% | +$36 | −$150 | +$5 | +$21 |
| the gray ones, at the level | 188 | 51% | +$1,057 (4/5) | | +$794 | +$714 |
| the gray ones, a minute later | 237 | 38% | −$571 (1/5) | | −$423 | −$1,123 |
| **with "pullback 10 candles+" set** (35 alerts, 7 a day), at the level | 26 | 58% | **+$460 (5/5)** | +$182 (4/5) | +$416 (5/5) | +$272 |
| …a minute later | 29 | 55% | **+$334 (4/5)** | +$334 | +$266 | +$179 |
| …the first 5 buys of a day | 21 | 57% | +$313 (5/5) | +$35 | +$270 | +$166 |

Read: as sent by default the alert is worth something only to an order already resting at the level, and even that
does not survive the hard count; a minute after the alert there is nothing left. The gray ones are no worse than the
announced ones (the push test is a count, not a sorter, as before). With the pullback's length set to 10 candles it
holds in every row, a minute late too. The exit that keeps a trade over the band is worse than the plain +20% here in
every row (a break of an old high is not a run along the band). Among the 101 announced (at the level, +20% / −10%):

| | Trades | In profit | Net |
|---|---|---|---|
| the push 10% to 20% | 38 | 37% | −$90 |
| 20% to 40% | 26 | 54% | +$273 |
| 40% and more | 19 | 58% | +$357 |
| up 20% to 50% on the day | 50 | 40% | −$18 |
| 50% to 100% | 18 | 44% | +$112 |
| 100% and more | 14 | 71% | +$441 (4/5 days) |
| the pullback 1 to 3 candles | 33 | 39% | +$96 |
| 4 to 9 | 25 | 40% | −$61 |
| 10 to 19 | 14 | 57% | +$222 (5/5) |
| 20 and more | 12 | 58% | +$239 |
| back to the basis | 11 | 45% | +$79 |
| back to the VWAP | 29 | 38% | −$48 |
| a 5% fall short of both | 44 | 55% | +$576 |
| the stock's first of the day | 64 | 47% | +$421 |
| its second or third | 24 | 46% | +$107 |

The push's volume does not sort them (5x to 20x +$270, 20x to 100x −$178, 100x and more +$477). Small counts, one week:
the pullback's length is the one reading that also held on the wider sample two days earlier; the push at 20% and the
day's gain at 50% or 100% are candidates to look at again when there are more days and real alert rows.

*The purple BRK alerts on larger candles, and sold at the alert candle's close* (`brk_alert_study.py … --tf N`; 12-06, the
operator, after the line tests below: "what if we increase a tf, and try sell full size at the candle's close (also, -20%
stoploss), or try to sell at the candle's close with our current POP exit rule?", "I meant only purple BRK alerts, not
those white lines"). The whole alert on N-minute candles (the script's own timeframe input), announced alerts only:

| Candles | Purple alerts (a day) | Bought at the level: +20% / −10% | …the candle's close, stop −20% | …+20% / −10%, else the candle's close | A minute later: +20% / −10% | …the candle's close, stop −20% |
|---|---|---|---|---|---|---|
| 3 minutes | 101 (20) | +$531, 80 trades, 46% | −$32, 37% | +$31 | −$19 | −$367 |
| 10 minutes | 62 (12) | +$77, 50 trades, 44% | −$316, 25% | −$171 | −$192 | −$545 |
| 15 minutes | 57 (11) | −$3, 47 trades | −$308 | −$212 | −$173 | −$476 |
| 30 minutes | 27 (5) | −$114, 23 trades | −$258 | −$224 | −$125 | −$305 |
| 60 minutes | 5 (1) | +$17, 4 trades | −$15 | +$29 | +$6 | −$21 |

A larger timeframe has fewer purple alerts and worse ones, and the alert candle's close is a worse seller than the
plan's own exit on every timeframe with enough trades to say so: at its candle's close a break is, more often than not,
back under the level. With the pullback set to 10 candles on 3 minutes (35 alerts): +$460 with +20% / −10%, −$5 at the
candle's close. So the 3-minute alert with the long pullback and the plan's exit is still the one version that holds.

*The purple BRK alerts under the POP's own settings* (`brk_alert_study.py`, its block "AS THE POP IS SET"; 12-06, the
operator: "what we measure same as our current POP configured?"). The helper's plan as it trades the POP, with a purple
BRK in the POP's place: a buy stop 1% over a high, its limit 1% over that, 15 minutes; one trade a stock a day, the
first five fills of a day, $300; all at +20%, stop −10%. 3-minute alerts, the same five days:

| | Trades | In profit | +20% / −10% | …the hard way | …kept past +20% over the band |
|---|---|---|---|---|---|
| **the POP plan itself** (pop_run_exit_study.py) | 25 | 52% | **+$268** | +$83 | **+$596** |
| purple BRK, 1% over the level as the alert fires, 5 a day | 24 | 46% | +$160 (3/5 days) | +$67 | +$81 |
| …every fill | 61 | 46% | +$292 | +$107 | +$38 |
| purple BRK, 1% over the alert candle's high at its close (the POP's own way), 5 a day | 22 | 36% | +$78 | −$15 | −$74 |
| …every fill | 41 | 39% | +$194 | +$102 | −$63 |
| purple BRK with "pullback 10 candles+", 1% over the level, 5 a day | 21 | 57% | +$235 (4/5 days) | −$43 | +$140 |
| …every fill | 24 | 58% | +$317 (5/5 days) | +$38 | +$187 |

Under the POP's settings the purple BRK is in profit and behind the POP on the same days, and the exit that keeps a
trade over the band, which doubles the POP's result, takes from the BRK's. Waiting for the alert candle's close (as a
POP's alert does) is worse than sending the order as the alert fires. The two cannot be added: they would share the
day's five trades and often the same stocks.

**TradingView's Cumulative Volume Delta as an exit** (`pop_cvd_study.py <candles> --pops <real_pops.csv> [--pess]`;
12-06, the operator, with "CVD 3 Time 1" under two 3-minute charts of TWG: "does tv's CumulativeVolumeDelta indicator
help with exits, at least when trading manually?"). The indicator has no tape: it counts each one-minute candle whole as
bought (closed over its open) or sold, and adds them up inside the 3-minute candle, so a candle's delta is the volume
of its green minutes less its red minutes. It has the candle's own colour on 80% of candles. Same five days.

*What follows a 3-minute candle* (25,453 candles of stocks in play, after their first POP alert; the close 10 candles on):

| This candle | Candles | 10 candles on | Lower 10 candles on |
|---|---|---|---|
| a red delta | 13,386 | +0.33% | 47% |
| a green delta | 11,982 | −0.06% | 54% |
| a big red delta (2x the 10 before) | 2,845 | +0.47% | 45% |
| a big green delta | 2,639 | −0.25% | 56% |
| a green candle with a red delta (selling inside it) | 2,396 | −0.30% | 55% |
| a green candle with a green delta | 8,417 | −0.12% | 55% |

A red delta is followed by a bounce a little more often than by a fall: it says what the candle already said.

*As an exit on the POP plan's trades* (a sign asked at a 3-minute close, sold at the next minute's open; $300 a trade):

| | The plan, 25 trades | Every fill, 91 trades |
|---|---|---|
| as set: all at +20%, stop −10% | +$268 | −$149 |
| + sell at a red delta | +$162 (3 of the 12 winners sold at +0.6%) | −$476 |
| + only in profit | +$119 | −$569 |
| + only after the trade was 10% up | +$165 | −$342 |
| + a big red delta (2x) | +$155 | −$564 |
| + two red deltas running | +$172 | −$513 |
| + the delta's sum since the buy under zero | +$119 | −$600 |
| **no target at all**, out at the first red delta once 10% up | +$520 (+$202 the hard way, against +$83) | +$97 (−$247, against −$427) |
| …without the two best trades | +$181 (as set +$152) | −$425 (as set −$268) |
| the helper's "kept over the band" exit, for comparison | +$596 | +$116 |

With the +20% target standing every delta sign is worse than doing nothing: it sells winners on the way up (the first
of the operator's two charts shows it: the largest red delta of TWG's climb on 12-01 came about halfway up). Only as
the seller of a trade that is let run past its target does it do something, about what the band rule does, a little
less, and it leans on a few runners. Not built.

*As a watch, not a sell* (the operator, the same day: "or, treat it's red candle as a watch and be prepared to sell
signal?"; the study's sections 4 and 4b). A red delta candle arms its own low for the next two candles, and the trade is
sold only when a one-minute candle trades under it. The low breaks after 51% of red delta candles; when it does the price
is 0.34% under the price sold at ten candles on (lower 54% of the time), when it holds it is 1.80% higher (lower 35%):
the wait throws out the red candles that bounce.

| | The plan, 25 trades | …the hard way | Every fill, 91 trades | Without the best two (plan) |
|---|---|---|---|---|
| as set: all at +20%, stop −10% | +$268 | +$83 | −$149 | +$152 |
| target standing + watch: a red delta | +$192 | | −$485 | +$76 |
| target standing + watch: a big red delta (2x) | +$230 | | −$368 | +$114 |
| target standing + watch: any red candle (no delta) | +$191 | | −$526 | +$75 |
| target standing + watch: a red candle on 2x volume (no delta) | +$241 | | −$294 | +$125 |
| no target, watch: a red delta, once 10% up | +$537 | +$297 | −$161 | +$265 |
| **no target, watch: a big red delta (2x), in profit** | **+$780** (5/5 days) | +$540 | +$93 | +$193 |
| no target, watch: a red candle on 2x volume, in profit | +$534 (5/5) | +$293 | +$72 | +$138 |
| the helper's "kept over the band" exit | +$596 | +$319 | +$116 | +$284 |

With the target standing the watch is still behind the plan as set, and the plain red candle is as good a watch as the
red delta: the indicator adds nothing there. As the way out of a trade that is let run (no target), the watch on a big
red delta is the best row on the plan's trades, the hard way too, but on the two best trades more than the band rule
is; a red candle on twice the volume does most of it without the indicator. Twelve winners in a week: a direction for a
hand on a runner, not a rule to build yet.

*The delta from 5-second slices, a first look* (`pop_fine_delta_study.py <the helper's logs folder>`; 12-06, the
operator, with the companion indicator `apps/web/src/tv/volume-delta-seconds.pine` on the chart: "would those 5 sec data
help with POP exits?"). The helper's 5-second candles of 12-03 and 12-04: 39 POP hours, of which **12 fill the plan's
buy**. Too few to rank anything: as set −$72, the watch on a red delta −$44 (one-minute slices) and −$61 (5-second
slices), every row within $30 of the next. What can be said already:

- the two readings are not the same thing: the same sign on 72% of 3-minute candles; the one-minute delta has the
  candle's own colour on 81% of them, the 5-second one on 67%, and reads less one-sided (|delta| ÷ volume: median 0.74
  against 0.39). The finer one says more that the candle does not;
- a red delta's low breaks within two candles as often either way (52% and 53%);
- the first stop (what these candles were saved for): −3% … −15% all between −$11 and −$93 on the 12 trades, no order
  in them. In the three minutes after the buy the price stood a median 8.7% under the trigger at its lowest, under −5%
  on 9 of the 12 and under −10% on 4: a tight stop is hit on most trades.

Each file ends 55 minutes after its alert, so a trade that runs longer is cut there: these candles can judge the first
minutes of a trade, not the exit of a runner. Rerun when there are 60 or more fills (two to three weeks of the helper
running).

**The breakout lines on 10-minute candles: bought 3% over a line, sold at the next line, stop −20%**
(`line_break_study.py <candles> --pops <real_pops.csv> [--tf 10] [--over 3] [--stop 20] [--list]`; 12-06, the operator,
with 10-minute charts of EVRL and SRTM and v59's white lines on them: "buy +3% from these lines (filling can take a
longer time) and sell at the next such line, also -20% stoploss", then "with top movers if possible"). The lines are the
script's (section 11 on 10-minute candles); a line appears at the close of the candle that began the pullback, so the
high it marks is already behind. Same five days, $300 a trade. Cut A = the day's own lines after the stock's first POP
alert (709 lines, 224 buys); cut B = the lines of the day before carried over too, as in the operator's examples, on
stocks known to pop that day (biased: the charts' picture).

| "Sold at the next line", read as | A: every buy | A: up under 50% at the buy | A: up 100%+ (top movers, 34 buys) | B (biased) |
|---|---|---|---|---|
| sold when the next line appears (doable) | −$720, 36% in profit, 1/5 days | +$625 | −$821 | −$2,997 |
| a sell limit at that line's level once it appears | +$492, 48%, 3/5 days (−$189 without the best two) | +$1,295 | −$393 | +$327 |
| at the line's high itself (hindsight: the line was not there yet) | +$5,114 | +$4,481 | +$383 | +$13,020 |

The control, the same stocks bought at random minutes and sold the same way: −$4.67 a trade against −$3.21 for the
lines' buys: the entry adds nothing. On 3-minute candles it is worse (−$3,997 and −$521 on 561 buys). The buy 0%, 1% or
5% over the line, or the stop at −10%, change nothing of note. The top movers are the worst group, not the best: 12 of
their 34 buys are stopped at −20%.

What the chart shows is the third row; the gap to the first is that a line is drawn only after its push has topped and
come back (5% or to the basis), so "the next line" is sold into the pullback, a median 26 minutes after the buy. The
operator's two examples in the replay: SRTM 12-04, bought 0.175 over the 0.1699 line, sold when the next line appeared,
+21% (that line's own level, 0.2736, would have been +56%); EVRL 12-04, bought 1.082 over the 1.05 line at 14:04
Tashkent and stopped a minute later (TWS's one-minute candles show lows of 0.75 at 14:05 and 0.77 at 14:06, under the
−20% stop at 0.866) before the run to 2.23. Not built.

*Exits that need no line from the future* (the operator, on LOBO 12-02: "I meant sold at the candle which breakout
should cross … we buy at the 2.34 at 19:33 (above the white line) and sell around 2.74 (where will be drown the next
white), or is it impossible?"). The next line's price is the breakout's own high: it is known only once the price has
turned. On LOBO the whole move, 2.20 to 2.73, is one minute (19:33 Tashkent, 13,055 shares), the high 2.74 prints the
minute after, and the next trades are at 2.49. What can be placed ahead is a target at a fixed distance. The same 224
buys (the day's own lines, 3% over, stop −20%), beside random minutes in the same stocks sold the same way:

| The sale | Net | In profit | A trade | Random minutes, a trade | Top movers (34) |
|---|---|---|---|---|---|
| at the breakout candle's close | −$1,159 | 26% | −$5.2 | −$6.1 | −$190 |
| a target +5% | −$208 | 73% | −$0.9 | −$2.6 | −$43 |
| a target +10% | +$394 (4/5 days) | 62% | +$1.8 | −$2.1 | −$101 |
| a target +20% | +$546 (4/5 days) | 50% | +$2.7 | −$1.9 | −$237 |
| a target +30% | +$760 (3/5 days) | 45% | +$4.2 | −$2.4 | −$424 |
| trailing 5% / 8% / 12% under the high | −$1,393 / −$1,906 / −$1,386 | 27–29% | | | |
| at the next line's own high (hindsight) | +$5,114 | 64% | +$22.8 | | +$383 |

A fixed target of 10% to 30% is a few dollars a trade ahead of random minutes: something, and far from the chart's
picture. A third to a half of those trades reach neither the target nor the stop and are counted at the day's last
price. The top movers lose with every exit. And the buy itself is the weak point in stocks like LOBO: a stop order
triggered at 2.34 inside a minute that runs from 2.20 to 2.73 on 13,000 shares does not fill at 2.34.

*A larger timeframe, sold at the breakout candle's close* (`--tfs 3,10,15,30,60`; the operator: "what if we increase a
tf, and try sell full size at the candle's close (also, -20% stoploss), or try to sell at the candle's close with our
current POP exit rule?"). The lines, the buy (3% over the newest line) and the breakout candle on each timeframe, the
day's own lines after the first POP alert:

| Candles | Lines | Buys | The candle's close, stop −20% | …a trade (random minutes) | The POP's exit (+20% / −10%), else the close | The POP's exit alone, to the day's end |
|---|---|---|---|---|---|---|
| 3 minutes | 1,564 | 561 | −$3,295, 25% in profit | −$5.9 (−$6.0) | −$2,970 | −$1,123 |
| 10 minutes | 709 | 224 | −$1,159, 26% | −$5.2 (−$6.1) | −$1,327 | −$860 |
| 15 minutes | 539 | 166 | −$785, 31% | −$4.7 (−$6.2) | −$1,057 | −$546 |
| 30 minutes | 332 | 77 | −$475, 32% | −$6.2 (−$6.1) | −$481 | −$81 |
| 60 minutes | 115 | 27 | +$55, 30% (−$459 without the best two) | +$2.1 (−$5.7) | −$348 | −$248 |

A larger timeframe gives fewer trades, not better ones: about a quarter to a third close over the buy at their candle's
close on every timeframe, and a trade loses about what a random minute in the same stock loses (the average is −0.5% to
−1.1% a trade with the 1% the sale is assumed to slip: the breakout candle closes, on average, about where the buy
filled). The one plus, 60 minutes, is 27 trades and one day. The POP's exit on top of the candle's close changes
nothing; without the close it loses less, and on no timeframe makes money. Top movers the same. Not built.

*The purple lines alone* (`--purple`; the operator: "did we measure the purple BRKs already?"). The 3-minute alert's
own purple BRKs are `brk_alert_study.py` above (101 alerts, a buy stop at the level +$531, a minute later −$19). The
line tests here took every line; with only the lines whose break would be purple (the push 10%+, 5x+ volume, the line
20%+ over the prior close: 244 of the 709 ten-minute lines, 86 buys) nothing is better: sold when the next line appears
−$741, a sell limit at it −$114, the breakout candle's close −$565, a target +10% / +20% / +30% +$50 / +$46 / +$172
(under a dollar or two a trade), trailing −$264 to −$465; the candle's close on 3 / 15 / 30 / 60 minutes −$1,229 / −$544
/ −$376 / −$87. Even with hindsight (sold at the next line's own high) the purple lines give +$781 against +$5,114 for
all of them: after a big push on volume the next high is not much higher.

*A POP that is one print, with the market far under the buy's trigger* (`pop_guard_study.py <the helper's logs> <its
candles>`; 12-07, the operator, with the helper's window and a chart of MXCT: the day's first candle one premarket print
at 1.60 with no body, yellow because the volume test's two candles before it were yesterday's closing ones; TWS quoted
1.34 x 1.39 as the helper decided, the spread 3.7%, and the buy stop went out at 1.62: "Is it safe to buy such moves?").
The helper's own decisions from 12-02 on (`auto_decision` joined to `auto_quote` by the alert), each passed POP played
from its one-minute candles as the plan has it (the buy minute's low counted):

| The POPs the helper passed, 12-02 to 12-04 | POPs | Filled | Trades | In profit | Net |
|---|---|---|---|---|---|
| every one | 72 | 20 | 20 | 35% | −$50 |
| the POP candle green | 55 | 17 | 17 | 29% | −$97 |
| …flat or red | 17 | 3 | 3 | 67% | +$46 |
| the trigger up to 2% over the ask at the decision | 24 | 9 | 9 | 44% | +$38 |
| …2% to 5% over it | 10 | 6 | 6 | 17% | −$119 |
| …5% to 10% over it | 19 | 3 | 3 | 33% | −$8 |
| …more than 10% over it | 14 | 1 | 1 | 100% | +$58 |

**Read:** such POPs are common (about half of what the helper passes has a flat or red candle, or a trigger more than
5% over the market) and they are not a real move, but the waiting buy is what deals with them: of 33 with the trigger
more than 5% away, 4 filled, and those four made +$50 together. Too few fills to build a guard on, and the two obvious
ones (a green candle, a near trigger) do not sort the trades here. What remains is the rare case of a second stray
print over the trigger: the buy then fills at the ask, far under the trigger its exits were worked out from. Not built.

*The divergence as an exit: the price up, the delta down* (`pop_cvd_study.py`, tables 6 and 6b; 12-07, the operator,
watching LICN and POAS live with the seconds' delta under the chart: "appeared bearish divergence and price dropped.
With PAOS also, at the top", "delta is working as a cheat-code"). Four signs at a 3-minute close, on the one-minute
delta: a green candle with a red delta; the same with a big one (2× the 10 before); the high since the buy made or met
again (within 1%) on a red delta; that high met again on under half the delta of the candle that made it. The plan's
25 trades (five a day, five days):

| Exit | Net | Hard count | Without the two best |
|---|---|---|---|
| as set: all at +20%, stop −10% | +$268 | +$83 | +$152 |
| the +20% target kept, and out at a divergence too (any of the four) | +$103 to +$237 | | |
| **no target**, out when the high is met again on under half its delta, once 10% up | **+$1,040** | +$441 | +$384 |
| no target, out at a new high on a red delta, once 10% up | +$921 | +$322 | +$303 |
| no target, out at a green candle with a big red delta, in profit | +$1,825 | +$276 | +$196 |
| no target, out at a green candle with a red delta, once 10% up | +$533 | +$305 | +$185 |
| for comparison: kept past +20% over the band (the helper's `runOverBand`) | +$596 | +$319 | |

On every fill (91 trades) the same exits are +$8 to +$1,692 against −$149 as set, and under zero without the two best,
as the plan is. **Read:** with the target standing a divergence only cuts trades short; in the target's place it is
ahead of the plan on both counts and at least level with the band exit, on 25 trades and a one-minute stand-in for the
seconds' delta. Table 1 says the same of single candles: a green candle with a red delta is the one pairing followed by
a fall (−0.45% ten candles on), a red candle with a red delta by a bounce (+0.45%). A candidate to set against the band
exit once there are real trades with seconds' candles; not built.

*A POP in the stock's first candles of the day: does its volume reading lean on yesterday's candles?*
(`pop_first_candle_study.py <candles> [--pess] [--list]`; 12-07, the operator, after MXCT: "yes, lets measure it
first"). The script's reading is the largest volume among the POP candle and the two candles before it over the
average of the 20 before those three; in a stock's first or second candle of a day the "two before" are the day
before's. The fix measured: those two count only when they are of the POP candle's own day (a reading can only fall).
On the five days, the replica's yellow POPs the plan takes:

| | POPs | Trades (every fill) | In profit | Net | Hard count |
|---|---|---|---|---|---|
| every yellow POP | 313 | 91 | 41% | −$149 | −$427 |
| in the stock's third candle of the day or later | 233 | 74 | 36% | −$435 | −$527 |
| in its first or second candle | 80 | 18 | 56% | **+$251** | +$65 |
| …that the fix would turn gray | **0** | | | | |

In none of the 80 did the biggest of the three candles come from the day before: the candle before a stock's first
candle is nearly always a quiet after-hours one (62 of 72 at 19:xx New York, 9 at 16:xx), and the POP candle's own
volume was at least 10.5 times the base (for 31 the base was zero). So the plan's numbers do not change (5 a day +$268,
every fill −$149), and MXCT is the rare case of a stock with no after-hours candle at all, so that its closing candles
stood right before the morning's first print. **Read:** the fix would cost nothing on this week and would have left
MXCT gray; the early POPs as a group are the plan's best, so nothing broader than this should touch them. Not built.

*The volume delta as an ENTRY filter for the POP* (`pop_cvd_study.py`, table 5; 12-06, the operator, on a 3-minute chart
of FGL with the VD-S indicator under it: "shouldn't we add a filter by the red candle of our VD-s indicator (1sec) when
we entering POP trade? Or, it's impossible to do that?"). The plan's buy is a stop order resting in TWS: it fills the
moment the price trades 1% over the POP candle's high, and a candle's delta is known at its close. So a filter can read
only the POP candle's delta and the candles that finished between the alert and the fill; of 91 fills 59 came in the
candle right after the POP, with nothing in between. The delta here is the one-minute one (the minutes inside each
3-minute candle), not the indicator's seconds. The plan's exit (+20% / −10%):

| | 5 a day: trades, in profit, net | Every fill: trades, in profit, net |
|---|---|---|
| as set: every POP | 25, 52%, **+$268** | 91, 41%, −$149 |
| skip when the POP candle's delta is red | 25, 40%, −$8 | 79, 41%, −$157 |
| skip when a candle between the POP and the fill was red | 25, 48%, +$179 | 76, 38%, −$295 |
| skip when the last candle finished before the fill was red | 25, 48%, +$178 | 74, 42%, −$52 |
| hindsight: the fill candle itself closed green / red | | 60, 45%, −$0 / 35, 34%, −$103 |

No filter that can be known before the fill does better than none (the hard count agrees: +$83 as set, −$286 / −$98 /
−$100). The fill candle's own delta does go with the worse trades, but it is known after the buy: that is the exit
question of tables 2 to 4b and of `pop_fine_delta_study.py` (too few fills yet). Not built.

The operator, next: "The red delta must be for the candle which we're entering, not for the candle where POP mark
drawn." Two more blocks in table 5 ("THE FILL'S OWN CANDLE") and `pop_fill_delta.py <the helper's logs>`:

| The fill's own candle, every fill | Trades | In profit | Net |
|---|---|---|---|
| as set | 91 | 41% | −$149 |
| known as the buy fills: the fill is in the candle's first minute (nothing to read) | 53 | 42% | +$62 |
| …later, the candle's delta green up to the fill's minute | 30 | 43% | −$117 |
| …later, the candle's delta red up to the fill's minute | 8 | 25% | −$94 |
| after it: sold at the fill candle's close when it closed red (20 sold there) | 91 | 34% | −$393 |
| …only when it closed red and under the buy's price (14) | 91 | 36% | −$232 |
| …only when the red delta is 2× the 10 before (14) | 91 | 36% | −$217 |

At the plan's five a day: as set +$268; sold at a red close +$155, red and under the buy +$215, a big red +$284 (one
trade sold). On the helper's 5-second candles (12 fills, 12-03 and 12-04) the fill candle's delta was red as the buy
filled in 2 of 12 and red at its close in 4 of 12; of those 4, three were green or flat at the fill. **Read:** the red
of the candle one enters in mostly appears after the buy; a buy with the candle already red before it is rare (8 of 91)
and did worse, too few to build on; selling when the entry candle closes red loses more than holding.

*The purple BRKs that break a yellow POP* (`brk_alert_study.py`, its block "BRKs THAT BREAK A YELLOW POP"; 12-06, the
operator, with two 3-minute charts of LICN, a yellow POP, the white line at its high and a BRK through it: "can we
measure BRKs only when they break yellow POPs?"). For each BRK, the last real yellow POP alert of the stock before its
candle; "breaks it" = the BRK is a new high since that POP's candle began. Bought at the level, +20% / −10% (after the
clock fix above):

| The purple BRKs | Alerts | Trades | In profit | Net | Hard count | A minute later |
|---|---|---|---|---|---|---|
| every one | 107 | 80 | 46% | +$545 | −$104 | +$15 |
| a yellow POP earlier that day | 72 | 61 | 51% | +$596 | −$53 | +$203 |
| …and a new high since that POP (it breaks the POP) | 66 | 55 | 51% | +$512 | −$137 | +$116 |
| ……the first mark after the POP (the POP's own line) | 45 | 42 | 45% | +$119 | −$67 | −$211 |
| ……the level is the POP candle's own high | 18 | 17 | 35% | −$89 | −$89 | −$159 |
| ……within 15 minutes of the POP | 15 | 15 | 33% | −$136 | −$228 | −$235 |
| ……15 to 60 minutes after it | 20 | 19 | 47% | +$79 | −$14 | −$57 |
| ……**more than 60 minutes after it** | 31 | 23 | 65% | **+$593** | +$129 | +$426 |
| no yellow POP before it that day | 35 | 19 | 32% | −$51 | −$51 | −$188 |

With the gray marks counted too, the breaks of a yellow POP are 105 trades, 40%, −$128 (the first mark after the POP 82
trades, −$125). **Read:** a yellow POP earlier in the day is a fair filter (it keeps all of the purple BRKs' profit on
two thirds of the alerts; the BRKs with none before them lose), but the picture on the chart, the POP, the line at its
high and the break a few candles later, is the losing part: within 15 minutes of the POP 15 trades, 33%, −$136, and
that break is what the helper's own POP buy (1% over the POP candle's high, for 15 minutes) already takes. The profit
is in the BRKs that come more than an hour after the POP (23 trades, 65%, 4 of 5 days ahead): the long pullback again,
as in the tables above. Small numbers; the hard count leaves only the last row ahead.

*Any BRK after a yellow POP, under the POP's own settings* (the same script, block "BRKs WITH A YELLOW POP, AS THE POP
IS SET"; the operator: "we have to measure this with any BRKs with yellow POPs, with the current POPs configuration"):
a buy stop 1% over the level as the alert fires, limit 1% over that, for 15 minutes, one trade a stock a day, $300, all
at +20%, stop −10%; "kept" = a trade kept past +20% over the band (`runOverBand`).

| BRKs of a stock that had a yellow POP earlier that day | Trades | In profit | +20% / −10% | Hard count | Kept over the band |
|---|---|---|---|---|---|
| any mark, gray too: the first 5 fills a day (the plan) | 25 | 36% | **−$159** | −$251 | −$206 |
| …every fill | 107 | 41% | −$37 | −$222 | −$190 |
| …a new high since the POP, every fill | 75 | 40% | −$127 | −$405 | −$220 |
| purple only: the first 5 fills a day | 21 | 52% | **+$209** | +$24 | +$63 |
| …every fill | 46 | 46% | +$179 | −$7 | −$27 |
| …more than 60 minutes after the POP, every fill | 21 | 57% | +$317 | +$39 | +$249 |
| …within 15 minutes of the POP | 14 | 29% | −$104 | −$197 | −$170 |
| gray only: the first 5 fills a day | 25 | 40% | −$69 | −$69 | −$101 |
| …every fill | 87 | 41% | −$56 | −$149 | −$80 |
| for comparison, the POP plan itself on the same days | 25 | 52% | +$268 | +$83 | +$596 |

The gray marks are what loses: with them the channel is under zero, without them it is +$209 on 21 trades, still behind
the POP plan and hurt, not helped, by the band exit. The yellow POP is no filter once the gray marks are in: the BRKs
with no yellow POP before them did better here (58 trades, 45%, +$415 every fill). Measured as a channel alone: in the
helper the stock's one trade of the day would often already be the POP's.

*The purple BRKs bought on the break candle's close over the line* (`brk_alert_study.py`, its block "THE BREAK
CANDLE'S CLOSE OVER THE LINE, ELSE THE NEXT BREAK"; 12-08, the operator: "can we measure purple BRKs, only if the
candle's close (maybe lower timeframes than 3min) which contains purple BRK is above the white breakout line, or if
it's closed below it then wait for price to break it? And it's exit rule is current POP rule, and also stop -15%").
The candle the break came in, on 3-, 2- and 1-minute candles: closed over the line → bought at the next one-minute
open (that minute counted whole against the stop); closed at or under it → a buy stop at the line for 30 minutes.
The 107 purple alerts of the five days; all at +20%:

| | Trades | In profit | Stop −10% | Stop −15% | Kept over the band (−10%) |
|---|---|---|---|---|---|
| for comparison: at the line as the alert fires (hard count) | 80 | 46% | +$545 (−$104) | +$653 (+$438) | +$245 (−$333) |
| for comparison: a minute later, whatever the close | 86 | 41% | +$15 | +$63 | −$218 |
| the 3-minute candle closed over the line (64 of 107): the next open | 56 | 45% | +$194 | +$186 | −$92 |
| …closed under it: the next trade over the line | 24 | 29% | −$272 | −$39 | −$354 |
| the 2-minute candle closed over (64): the next open | 55 | 49% | **+$377** | +$171 | +$166 |
| …closed under it: the next trade over the line | 26 | 42% | −$3 | +$29 | −$154 |
| the 1-minute candle closed over (71): the next open | 61 | 48% | **+$325** | +$316 | +$141 |
| …closed under it: the next trade over the line | 23 | 39% | −$70 | −$130 | −$187 |

Under the POP's limits (one trade a stock a day, the first five a day, $300), the close over the line only: 3-minute 22
trades, 55%, +$275; 2-minute 23, 57%, **+$413** (4 of 5 days, +$297 without the two best); 1-minute 23, 52%, +$234;
with the stop at −15% +$237 / +$281 / +$232; the whole rule (with the wait for a second break) +$139 / +$131 / +$46.
The POP plan itself on those days: 25 trades, 52%, +$268 (+$83 on the hard count, which is the count these rows
already are). **Read:** waiting for the close over the line is what the BRK lacked: it turns "a minute later" (+$15)
into +$194 to +$377 and does not need the fill at the line, which the hard count takes away. The second half of the
rule loses: an alert whose candle closed back under the line is best left alone. A stop at −15% does nothing for the
close entries (it is what saves the buy at the line: −$104 → +$438) and the band exit still costs. Three timeframes
agree in sign and size, on 22 to 61 trades each: the best BRK entry measured so far, and still one week.

*Thin stocks among the purple BRKs* (the same script, block "THIN STOCKS"; 12-08, the operator, with a 2-minute chart
of LCU, a purple BRK in a stock that trades a few hundred shares a candle with the quote 5.82 × 6.34: "also, ignore
such weak stocks maybe"). The reading: the dollars a minute traded in the ten minutes before the break (a minute with
no trade counts as none). The close over the line, bought at the next open, +20% / −10%, every alert:

| Dollars a minute before the break | Alerts | 2-minute close: trades, net | 1-minute close | 3-minute close |
|---|---|---|---|---|
| under $5K | 21 | 8, −$22 | 9, −$43 | 10, +$49 |
| $5K to $20K | 20 | 10, −$10 | 11, −$34 | 9, +$10 |
| $20K to $100K | 30 | 13, +$121 | 14, +$16 | 12, −$15 |
| $100K and more | 36 | 26, **+$277** | 29, **+$376** | 26, +$115 |

Under the POP's limits (one a stock a day, the first five a day) a floor costs: with $20K and more a minute the
2-minute close makes +$164 where all of them made +$413 (1-minute +$101 against +$234, 3-minute −$88 against +$275),
with $5K and more +$320 / +$142 / +$134: the day's first five are often premarket breaks, when little is traded, and
the floor trades them for later ones. Only one of the 107 alerts had a trade in under 15 of the 30 minutes before it:
these files are stocks that popped that day, and a stock as thin as LCU is rare among them; on the whole watchlist it
is not. **Read:** the thin ones are where nothing is made (about zero on 41 alerts), the busy ones carry the profit on
the 1- and 2-minute closes; so a low floor takes alerts away at no cost a trade, and a high one is not worth what it
does to a plan of five trades a day. A floor of $5K a minute would have left LCU gray.

*Small candles among the purple BRKs* (the same script, block "SMALL CANDLES"; 12-08, the operator, with 2-minute
charts of GEMI, whose candles are a percent or two, and JLHL, whose candles are five and ten: "maybe we need to ignore
the BRKs with such small candle, and enter to these longer ones?"). Two readings: the average high-to-low of the ten
3-minute candles before the break's, and the break's own candle, high over low, on the timeframe whose close is waited
for. The close over the line, bought at the next open, +20% / −10%, in thirds of the alerts:

| | 2-minute close: trades, net | 1-minute close | 3-minute close |
|---|---|---|---|
| the ten candles before under 2.8% high to low | 15, +$54 | 17, −$8 | 18, +$16 |
| …2.8% to 5.9% | 21, +$108 | 22, −$14 | 19, +$188 |
| …5.9% and more | 20, **+$272** | 23, **+$404** | 20, +$46 |
| the break's own candle, the shortest third | 19, +$37 | 18, −$130 | 19, −$44 |
| …the middle third | 17, −$21 | 22, +$229 | 18, −$36 |
| …the longest third (12.1% / 9.5% / 14.4% and more) | 21, **+$356** | 23, +$216 | 20, **+$239** |
| the break's own candle 10% and more, every alert | 27, 52%, **+$360**, 5/5 days | 22, 50%, +$252 | 28, 46%, +$193 |
| …under the POP's limits (one a stock a day, five a day) | 21, +$290 | 17, +$55 | 20, +$145 |

**Read:** the operator's eye is right again: the breaks out of small candles make nothing, and a break candle 10% long
keeps the whole profit of the close entries on half the trades (2-minute: 27 trades for +$360 where 55 made +$377;
3-minute: 28 for +$193 where 56 made +$194). As with the thin stocks it is the quality of an alert that rises, not a
five-a-day plan's total (+$290 against +$413 on the 2-minute close: fewer than five long ones on some days). And it is
the third cut of the same 107 alerts in one evening (the close, the dollars, the candle's length): the picture is one
picture, a BRK is worth taking where the stock is really moving, but each threshold is fitted to one week.

*The close entries with the band exit, beside the POP plan* (the same script, block "THE CLOSE ENTRIES WITH THE BAND
EXIT", and `pop_run_exit_study.py . <candles>`; 12-08, the operator: "what if we measure with runOverBand enabled? and
compare with POP?"). One trade a stock a day, the first five a day, $300; "kept" = a trade over the band at +20% is
kept, its stop to +10%, sold at a 3-minute close under the band:

| Five a day | Trades | All at +20%, stop −10% | Kept over the band |
|---|---|---|---|
| the POP plan (the buy minute's low counted) | 25 | +$268 (+$83) | **+$596** (+$319) |
| BRK, the 2-minute close over the line | 23 | **+$413** | +$310 |
| …and the break's candle 10%+ long | 21 | +$290 | +$239 |
| BRK, the 3-minute close over the line | 22 | +$275 | +$176 |
| …and the break's candle 10%+ long | 20 | +$145 | +$113 |
| BRK, the 1-minute close over the line | 23 | +$234 | +$147 |

Every alert, the 2-minute close: +$377 as set, +$166 kept (the 10%+ candles +$360 / +$212); every POP fill −$149 as set,
+$116 kept. The BRK rows are bought at an open, so their count is already the hard one. **Read:** the band exit takes
from every BRK entry what it gives the POP. A POP is the start of a move and the band is still under it when +20%
comes; a BRK is bought after a push and a pullback, at a new high, where +20% more is often the top. So the two want
different exits: the POP kept over the band, the BRK sold at +20%. With each at its own exit they are in one league
(POP +$596, or +$319 on the hard count; BRK +$275 to +$413), and they cannot be added: they would share the day's five
trades. What a plan of both would make is not measured.

*The same with the stop at −15%* (`pop_run_exit_study.py . <candles> --stop 15`, and the BRK block's last two
columns; 12-08, the operator: "if stop -15% ?"). Five a day:

| Five a day | Trades | Stop −10%: at +20% | …kept over the band | Stop −15%: at +20% | …kept over the band |
|---|---|---|---|---|---|
| the POP plan | 25 | +$268 (hard +$83) | +$596 (hard +$319) | +$285 | **+$613** |
| BRK, the 2-minute close over the line | 23 | **+$413** | +$310 | +$281 | +$177 |
| BRK, the 3-minute close | 22 | +$275 | +$176 | +$237 | +$138 |
| BRK, the 1-minute close | 23 | +$234 | +$147 | +$232 | +$140 |
| BRK, the 2-minute close, the candle 10%+ long | 21 | +$290 | +$239 | +$157 | +$107 |

Every POP fill (91 trades): −$149 at +20% and +$116 kept with the stop at −10% (hard −$427 / −$220); **+$172 and +$352
with it at −15%**, and the hard count is the same to the dollar: in no trade did the buy's own minute fall 15%.
**Read:** the BRK's close entries gain nothing from a wider stop (the same or less on every row; they are bought at a
close, after the candle's wick). The POP is bought inside a candle, on the way up, and the −10% stop is what that
candle's own wick takes out: the hard count of the plan is +$83 because of it. At −15% the plan makes about the same
on the easy count (+$285 against +$268, 60% in profit against 52%), keeps it on the hard one, and over every fill it
turns from a loss to a profit. It is the first setting of the POP's exit that looks better on both counts; five days of
a replica, and a stopped trade then costs 16% where it cost 11%.

*A conditional stop for the POP: a close under the Bollinger basis* (`pop_early_exit_study.py <candles> --own [--run]
[--pess] --only "as set,a close under the band,a 3m close under the EMA,a 1m close under the 1m"`; 12-08, the
operator: "lets make conditional stp, so we keep our default -10% stp also if candle closes under the bb basis we
close"). The −10% stop stands; besides it the shares are sold at the next one-minute open when a candle closes under
the middle line of a band (20, 2): the 3-minute band's (its SMA, and the EMA the helper's own band has), or the
one-minute band's of the operator's chart; each also only while the trade is in loss. `--run` puts the helper's
`runOverBand` in the target's place (the early exit acts until +20% trades). The plan's five a day (hard count):

| Besides the −10% stop | All at +20% | Kept over the band |
|---|---|---|
| nothing (as set) | **+$268** (+$83) | **+$596** (+$319) |
| a 3-minute close under the band's middle (SMA 20) | +$206 (+$10) | +$533 (+$246) |
| …in loss only | +$252 (+$57) | +$580 (+$293) |
| a 3-minute close under the EMA 20 (the helper's band) | +$195 (−$1) | +$522 (+$235) |
| …in loss only | +$252 (+$57) | +$580 (+$293) |
| a 1-minute close under the 1-minute band's middle | +$172 (−$26) | +$500 (+$210) |
| …in loss only | +$227 (+$29) | +$555 (+$265) |

Every fill (91 trades): −$149 as set, −$368 to −$512 with any of them (kept over the band: +$116 as set, −$3 to −$147).
What it does there: of the 49 trades the stop takes, 11 to 15 are sold earlier, at −5% to −7% where the stop costs
−11%; of the 28 that reach +20%, 4 to 7 are sold first, at −4% to +0%. **Read:** the same answer as on 12-04, on a day
more and with the line asked for: a POP is bought at a spike, and a close back under the middle line a few candles
later is the ordinary pullback of the ones that go on. The close under the basis saves a few percent on a quarter of
the losers and gives up the whole +20% of a fifth of the winners. Not built.

*…only for the trades in loss* (the same script; the operator: "can we apply this to only failing ones which are with
the negative pnl??"). That is the "in loss only" row above, and the same close under the band's middle asked for only 3%,
5% or 7% under the buy; beside them the loss alone, with no line: a 3-minute close so far under the buy. Five a day,
kept over the band (hard count); every fill, kept over the band (hard):

| Besides the −10% stop | Five a day | Every fill |
|---|---|---|
| nothing (as set) | +$596 (+$319) | +$116 (−$220) |
| a close under the band's middle, in loss | +$580 (+$293) | −$56 (−$403) |
| …and 3% / 5% / 7% under the buy | +$580 / +$580 / +$590 | +$28 / +$18 / +$2 |
| a 3-minute close under the buy (no line) | +$552 (+$225) | +$75 (−$295) |
| **a 3-minute close 3% under the buy** | **+$632** (+$333) | **+$256** (−$120) |
| a 3-minute close 5% under the buy | +$592 (+$293) | +$207 (−$169) |

With the plain +20% target the 3% row is +$304 against +$268 (hard +$96 against +$83) and −$86 against −$149 on every
fill (hard −$403 against −$427). **Read:** in loss or not, the band's middle line adds nothing: asked for deeper in
loss it only comes back to the plain stop. The loss alone does a little: a candle that closes 3% under the buy sells
28 of the 49 trades the stop would take, at −5.8% where the stop costs −11%, and one to three of the winners. It is
ahead of the plain stop in all eight comparisons, by $13 to $140, on one week: a candidate, not a finding. (On 12-04,
on four days, the same row was not ahead; the helper's entry was another then.)

*Around the 3% close, and against a plainly tighter stop* (the same script, `--run`; the operator: "I'm trying to cut
loss earlier as possible, so they don't hurt the profitable ones. Is this new … rule [better] than our current one?").
Kept over the band; the hard count in brackets:

| Besides the −10% stop | Five a day | Every fill |
|---|---|---|
| nothing (as set) | +$596 (+$319) | +$116 (−$220) |
| a 3-minute close under the buy | +$552 (+$225) | +$75 (−$295) |
| a 3-minute close 2% under the buy | +$644 (+$344) | +$239 (−$137) |
| a 3-minute close 3% under the buy | +$632 (+$333) | +$256 (−$120) |
| a 3-minute close 4% under the buy | +$610 (+$311) | +$299 (−$77) |
| a 3-minute close 5% under the buy | +$592 (+$293) | +$207 (−$169) |
| a 1-minute close 3% under the buy | +$550 (+$257) | +$131 (−$225) |
| a 1-minute close 5% under the buy | +$494 (+$192) | +$159 (−$206) |
| the stop itself at −7% | +$514 (+$66) | +$124 (−$361) |
| the stop itself at −5% | +$595 (−$148) | +$305 (−$591) |

**Read:** yes, a little, and not by luck of one number: 2%, 3% and 4% under the buy on a 3-minute close are all ahead
of the plain stop on both sets and both counts, by $14 to $48 on the plan's 25 trades and $91 to $183 on all 91; at the
buy's own price it sells too many that come back, at 5% it is the plain stop again. A one-minute close is too quick
(worse on the plan). And the stop itself moved closer is what not to do: it looks even on the easy count and falls
apart on the hard one (−5%: +$595 → −$148), because the wick of the candle the buy fills in takes it out. A close is
what tells a failing trade from a wick. One week of a replica; not built.

*Every early exit against the plain stop, and what else* (`pop_early_exit_study.py <candles> --own [--run] [--pess]
[--stop 15] [--delay 3]`; 12-08, the operator: "how can we improve it? What else can you suggest? Think harder"). All
of the script's rules, old and new, each against the plain stop in eight comparisons (five a day and every fill; the
+20% target and the band exit; the easy count and the hard one). Ahead in all eight:

| Besides the −10% stop (kept over the band; hard count in brackets) | Five a day | Every fill | The least it adds |
|---|---|---|---|
| nothing (as set) | +$596 (+$319) | +$116 (−$220) | |
| 9 min after the buy the price is not over it → sold | +$696 (+$392) | +$294 (−$72) | +$71 |
| a close 3% under the buy, in the first 30 min only | +$658 (+$358) | +$316 (−$59) | +$39 |
| a close 3% under the buy by a trade never 3% up ("never worked") | +$630 (+$354) | +$383 (+$47) | +$34 |
| a close 3% under the buy, at any time | +$632 (+$333) | +$256 (−$120) | +$13 |
| the 9 minutes, or never worked | **+$710** (+$406) | **+$399** (+$32) | +$87 |

- **The time stop is the largest and the least sure:** at 6 minutes it is mixed and at 12 worse than the plain stop
  (+$565 / +$140). The "never worked" cut and the 30-minute window have neighbours that agree (2% under: +$34 / +$242;
  never 5% up: +$9 / +$128; the first 9 or 15 minutes: +$57 / +$180, +$62 / +$138).
- **What never helps:** the stop itself moved closer (−5%, −7%, 1 to 2 ATR: even on the easy count, −$148 to −$810
  on the hard one), the MACD, the RSI, the band's middle or basis, the VWAP, a one-minute close.
- **How the stop's trades die** (49 of 91): 17 within 3 minutes of the buy, 10 in 3 to 10, 9 in 10 to 30, 13 later;
  the median one had been 3% up first. A third are over before any 3-minute candle has closed: no close can cut
  those, only the entry or the stop's distance.
- **The stop's distance and the cut are two tools for two deaths.** With the stop at −15% (`--stop 15`) the plan is
  +$613 and +$352 on both counts (no buy minute falls 15%); with "never worked" besides, **+$621 and +$389 (hard +$621
  and +$384)**; the 9 minutes or the 30-minute window then cost on every fill (+$282, +$280): a wider stop lets more
  trades come back, and a cut sells some of them. So: the stop far enough that a wick does not take it, and a close
  for the trades that never got going.
- **The entry.** Fills within 3 minutes of the alert are the weak ones (59 trades, 32% in profit, −$339 as set; the 32
  later ones 56%, +$455). Sending the buy 3 minutes late (`--delay 3`) makes every fill +$314 on 54 trades (hard
  +$256) where it was +$116 on 91, and the plan's five a day −$55 where it was +$596: another five trades are the
  day's first. Not usable as it is; the split is worth looking at again with more days.
- The POP candle's wick and the buy's distance over its close do not sort the trades (the middle third is the worst).

**Read:** the best-founded change is the pair in the fourth bullet (stop −15%, and a 3-minute close 3% under the buy by
a trade that was never 3% up → sold): +$621 / +$389 against +$596 / +$116 as set, and against +$319 / −$220 on the hard
count. One week, 25 and 91 trades, a replica; and seventy rules were looked at to find it.

*That pair on the helper's own days: it does not hold* (`pop_real_replay.py <the helper's logs folder> [--pess]
[--list]`; 12-08, the operator: "can you measure POPs applied this new rule and runOverBand enable, with real 5 days
logs, to see what is the current result and what would be the result with these new rules?"). Not the replica: the
helper's log says which POP alerts it passed (`auto_decision`: placed, would place, or stopped only by a full day) and
what it really bought and sold (`fill`), its saved one-minute candles say what the price did. Four days, 12-02 → 12-07
(the alert is a 3-minute one since 12-02); 106 POPs passed, 30 stock-days whose buy would fill.

| | as set: stop −10%, kept over the band | stop −15% | stop −10% and the cut | the pair: −15% and the cut |
|---|---|---|---|---|
| the 13 real paper buys that have candles, from their real price and minute (before commissions) | −$68 | | | −$127 |
| every POP passed, the first five fills a day (20 trades, net) | **+$217** | +$98 | +$154 | +$97 |
| every POP passed, every fill (30 trades, net) | **+$1** | −$124 | −$103 | −$204 |

(The hard count changes the last column by $4. The 13 real buys made −$75 in fact; 12-03 and 12-04 ran with older
exits. On 12-07, the one day run as set, the replay says stop / kept to the floor / stop where the helper's fills say
−11.0% / +11.3% / −9.7%. CHGA and UPLD of 12-07 had no candle file yet.)

- **The −15% stop:** of the 14 trades the −10% stop took, one was still alive at −15%; the other 13 lost 5% more. On
  the replica it was 15 of 49, and almost all of that on one day: its gain by day was −$59 / +$334 / +$39 / +$13 /
  −$89, so 12-01 alone. On the three days both studies have, the replica says what the real alerts say.
- **The cut:** it sold 12 to 14 trades; six losers lost $77 less between them, and three winners were sold on their
  first dip (STEM +$58 → −$19, NCT +$44 → −$22, SXTC +$25 → −$7): $175. On the replica it sold 0 or 1 winner of 5.
- **Read:** the scan found its best pair on five days of which two (11-30, 12-01) carried it, and those two are the
  days the real alert was a one-minute one. On the days that can be checked against the helper's own log the plan as
  set is ahead of every variant, by $120 on the plan's trades and $205 on every fill. Thirty trades; it says the pair
  is not shown, not that it is wrong. Not switched on: the helper gets the cut as a setting that starts on "watch"
  (it writes down what it would have sold; the stop stays at −10%), so that real trades grade it.

*What on the helper's own days separates the trades that paid?* (`pop_real_scan.py <the helper's logs folder> [--pess]
[--from 2026-11-30 --to 2026-12-01]`; 12-08, the operator, after the replay above: "I asked to find a way to improve
current results, but what we got worse results at the end. I'm sure there is way to improve it using current logs.
Maybe, changing timeframe, or slighltly changing our rules or strategies"). Every yellow POP alert the helper heard,
the skipped ones too, with the readings it logged, on its own candles; today's rules applied to every day; one thing
changed at a time. Four days of the 3-minute alert (12-02 → 12-07: 105 alerts pass, 33 fills) and, apart, the two days
before (1-minute alerts, 13 fills). As set: **+$303 at five a day, +$37 on every fill; six days +$626 / +$353.**

| One thing changed (12-02 → 12-07) | Five a day | Every fill |
|---|---|---|
| as set | +$303 | +$37 |
| the buy stop 0 / 0.5 / 2 / 3 / 5% over the high (now 1%) | +$58 / +$212 / +$174 / +$244 / −$40 | −$321 / +$7 / −$32 / +$35 / −$40 |
| the buy waits 3 / 6 / 9 / 30 / 60 min (now 15) | +$103 / +$203 / +$203 / +$297 / +$146 | +$14 / +$18 / +$48 / −$34 / −$114 |
| the buy sent 1 / 2 / 3 / 6 min late | −$35 / +$60 / +$122 / −$41 | −$74 / −$51 / +$38 / −$41 |
| the stop −5 / −7 / −8 / −12 / −15% (now −10%) | +$274 / +$281 / +$255 / +$261 / +$199 | +$5 / +$5 / +$9 / −$53 / −$102 |
| the target +10 / +15 / +25 / +30 / +40%, kept over the band | +$189 / +$141 / +$303 / +$309 / +$202 | −$62 / −$118 / +$24 / +$30 / −$77 |
| a kept trade's stop at 0 / +5 / +15% (now +10%) | +$219 / +$258 / +$237 | −$47 / −$8 / −$29 |
| the first 3 / 4 / 6 / 8 fills a day (now 5) | +$221 / +$241 / +$234 / +$120 | |
| not kept over the band: all at +20% | +$368 | +$129 |
| the band on 1 / 2 / 5-minute candles (now 3) | +$332 / **+$375** / +$299 | +$66 / **+$109** / +$13 |

- **The rules stand where they should.** The entry's distance and wait, the stop, the target and the count each lose
  when moved either way. Of the filters: the pops of 10-12% the 12% floor skips lost on all six days (−$358 and −$181),
  a list stock under the RVol limit −$96, a late alert −$157; prices under $0.50 made +$203 as trades of their own and
  cost $98 when let into the day's five.
- **Kept over the band or not is two runners.** On the four days all at +20% is ahead by $65 (every day in profit);
  with the two days before, kept is ahead by $79 (+$626 against +$547): LICN twice and SLGL made +$473 of it.
- **The band on 2-minute candles** is the one change ahead on both sets and both counts (+$72 and +$19; six days
  +$718 / +$445). Fourteen kept trades: four sold higher, three a little lower, LICN alone +$54. A candidate, not shown.
- **The hours** (six days, every fill; New York): 04:00-07:00 12 trades, 67% in profit, **+$406**, in profit on each of
  the five days it traded; 07:00-09:30 12 trades +$41; 09:30-11:00 18 trades −$67; later 5 trades −$61. The day's first
  fill made +$191 on the four days, the sixth and later ones lost. Five a day already keeps most of the late ones out:
  no cut-off hour adds to it (04:00-09:30 only: +$493 against +$626).
- **What the paper run lacked was the first hours, not a rule.** 12-02 was Watch only; on 12-03 the helper was switched
  On at 17:15 Tashkent, after LICN (+$165) and ARQQ (+$58) of 14:03: −$110 in fact, +$193 in the replay. On the two
  days it ran from 14:00 the fact and the replay agree (12-04 +$63 / +$64; 12-07 −$1 / −$1 before commissions).
- **What the replay does not know:** IB refused 5 of the 45 buys the helper sent (closing-only, small-cap compliance
  restrictions: BYAH, FMFC, JYD, FOFO, SXTC; the last two +$83 in the replay), and two triggered buys filled far under their trigger
  after the breakout had failed (GP 1.47 for 1.57, EZGO 6.41 for 7.34).

**Read:** nothing to change on this evidence. Sixty variants on four days would crown the luckiest, as the scan did
with the cut; the one with support in both sets is the 2-minute band, to be read again as days accumulate.

*The POP on 5, 10 and 15-minute candles* (`pop_htf_study.py <the helper's logs folder> [--as-loaded]`; 12-08, the
operator: "measure same rules with higher timeframes, such as 5min, 10min, 15min, with our current logs"; measured by a
separate agent, its numbers rerun). No real alerts of those timeframes exist, so the script's replica finds the POPs on
candles built from the helper's one-minute ones; the plan as set on each (pop from 12%, $0.50, 04:00-16:00, the buy 1%
over the POP candle's high for 15 minutes, +20% / −10%, kept over the 3-minute band), six days, played on one-minute
candles.

| POP on | Five a day | Every fill | Hard count | Days in profit (five a day) |
|---|---|---|---|---|
| 3-minute | **+$478** (30 trades) | **+$411** (76) | +$82 / +$16 | 4 of 6 |
| 5-minute | +$95 (30) | −$45 (72) | +$35 / −$164 | 3 of 6 |
| 10-minute | −$242 (30) | −$613 (52) | the same | 3 of 6 |
| 15-minute | −$105 (28) | −$354 (40) | the same | 2 of 6 |

- **10 and 15 minutes lose every way measured** (both counts, every exit and buy variant, the 640 stock-days all four
  can judge from the day's start). The alert comes at a longer candle's close and the buy sits over a higher high: in
  the same stocks the 10-minute buy is later in 18 of 32 cases and higher in 19 (median +6.5%); 6 of its 52 trades are
  kept past +20% against 23 of 76 at 3 minutes.
- **3 against 5 minutes is not firm:** the 5-minute +$95 is one trade (TRUG +$251), the 3-minute every fill is −$5
  without its best two, and on the hard count the two stand at +$82 and +$35.
- The band on 2-minute candles is ahead of the 3-minute one at 3, 5 and 15-minute POPs (3-minute POPs: +$620 / +$699);
  the band on the signal's own timeframe is worse at each; a buy that waits five candles in place of 15 minutes never helps.
- **The replica's level is not the plan's.** On 12-02 → 12-07 it sends 272 of the 289 real yellow alerts it could see
  and takes 16 of 20 / 40 of 46 of their trades with the same fills, but it cannot apply the list's RVol, the spread and
  the late-alert rules: +$72 / −$197 where the real alerts make +$303 / +$37. Between timeframes it is like for like.
- **⚠️ What it found about every replica study on the helper's candles:** TWS's files hold a flat zero-volume candle
  for each minute with no trade (over half of all rows), which TradingView's chart does not have. Fed as loaded, the
  3-minute replica sends 555 yellow POPs of which 229 sit on a real yellow's candle (149 were gray in fact, 177 nothing);
  fed the traded minutes of 04:00-20:00 with the day before put back, 310 of which 272 do. `pop_early_exit_study.py`,
  `pop_break_study.py`, `pop_tf_study.py`, `pop_run_exit_study.py` and the others feed the files as loaded: about 6 in
  10 of their yellow POPs were not real alerts. Read their numbers so; a replica on these files must drop the
  untraded minutes (`chart()` in `pop_htf_study.py`), and where real alerts exist (`pop_real_scan.py`) use those.

*The TAP bought over its candle's close, with the POP plan's rules* (`tap_cross_study.py <the helper's logs folder>
--taps data/taps_live_1207.csv --real data/vwaps_real_1204.csv`, the real TAPs from `export-taps.sql`; 12-08, the
operator: "can we also measure TAP alerts with our 5 day logs, with the same enter and exit rules, when price crosses
over the TAP's candle's close?", and "the green tap alerts are very few, if it's needed we should increase current
dollar amount for each trade"; measured by a separate agent, its numbers rerun). Real TAP alerts exist for 12-04 and
12-07 only (91, 13 of them green), so the script's replica (`pinesim.simulate_tap`, on the traded minutes) finds the
TAPs on the six days: it has 11 of the 13 real green ones, 9 with the same close, and no green one the script did not
send. Counted only after the stock's first POP alert of the day (the candle files are of stocks that popped). The buy:
a stop at the TAP candle's close, limit 1% over, 15 minutes; then all at +20%, stop −10%, kept over the 2-minute band.

| Green TAPs, $300 a trade, net | Trades | In profit | Net | Without the best 2 | Days in profit |
|---|---|---|---|---|---|
| the replica, six days, after the first yellow POP | 9 | 67% | **+$223** | +$26 | 3 of 6 |
| the replica, after the first POP of either colour | 12 | 67% | **+$354** | +$102 | 3 of 6 |
| the real alerts, 12-04 and 12-07, after a yellow POP | 4 | 75% | +$135 | −$10 | |
| the real alerts, after a POP of either colour | 7 | 71% | +$178 | +$15 | |
| gray TAPs, the replica (for the contrast) | 15 | 40% | −$28 | −$125 | 3 of 6 |

- **Few, and two trades carry it.** Two or three playable green TAPs a day. WFF 12-07 (+$121) and SXTC 12-04 (+$77)
  are $198 of the $223; with EVRL 12-04 (+$131, a replica TAP from before the alert went live) $252 of the $354; of the
  real alerts WFF alone is $121. About +$25 to +$30 a trade, where the POP plan makes +$22 at five a day.
- **"Crosses over the close" filters nothing:** 16 of 17 buys fill, each in the minute after the TAP candle. This is
  the green TAP bought at its close. The stop 1% over it: +$254 on 8 trades, +$412 on 10; noise at this size.
- **The exit:** the 2-minute band +$223 / +$354, the 3-minute one +$165 / +$280, all at +20% +$188 / +$269 (and ahead
  without the best two). Eleven trades cannot rank them.
- **A larger amount a trade** (the day's $1,500 over fewer trades; net / the worst trade): 3 × $500 +$379 to +$600 /
  −$58; 2 × $750 +$572 to +$900 / −$87; 1 × $1,500 +$519 to +$784 / −$174, and a loss without the best two. With two
  or three fills a day the trades are the same up to $750: the size multiplies a two-trade result.
- **Not in it:** a TAP on a stock with no POP that day (38 of the 78 real gray ones were), and year-line TAPs on two
  thirds of the stock-days (the year line is only where it could be fitted to TradingView's own).

**Read:** the green/gray split points the right way and the entry is not a losing one, on nine to twelve trades of
which two made the profit. Not enough to automate or to size up; the real alerts accumulate in `tier_events` by
themselves (`export-taps.sql`), and two more weeks of them is the measurement.

*The first alert after each hour mark of the pre-market* (`first_of_hour_study.py <the helper's logs folder>`, the
real alerts of every colour in `data/pop_brk_live_1208.csv`; 12-08, the operator: "for pre-market session what if we get
only very first any color BRK or POP (which one comes first) with 1min tf, for the first minutes of 14:00, 15:00, 16:00,
17:00, 18:00, one trade with one ticker?"; measured by a separate agent, its numbers rerun). A slot is an hour mark,
04:00 to 08:00 New York, and the first POP or BRK alert of any colour in the 5, 10 or 15 minutes after it, over all
stocks: one trade a slot, a stock once a day. (a) the plan's buy (a POP: 1% over its candle's high for 15 minutes; a
BRK: the next minute's open), (b) the next minute's open for both; then the exit as set (the 2-minute band).

| The real alerts, any colour, 15-minute window | Slots | (a) the plan's buy | (b) the next open |
|---|---|---|---|
| the 1-minute alert, 11-30 and 12-01 (POP only) | 10 | 5 trades, 60%, +$414 (+$66 without the best 2; hard +$197) | 9 trades, 44%, +$339 (−$132) |
| the 3-minute alert, 12-02 → 12-07 (BRK on 12-07) | 20 | 9 trades, 33%, **+$8** (−$187) | 18 trades, 33%, **−$132** (−$287) |
| …strong ones only | | 6 trades, −$147 | 17 trades, −$260 |
| the plan as set on the same six days, five a day | | 30 trades, 60%, +$763 (+$362) | |

- **The 1-minute days are three trades** (SLGL +$183, SRTM +$166, LICN +$139), and the open-buy's +$339 is SRTM
  bought on a dip print: at the open of the alert's own minute the same row is −$139.
- **On the alert as it runs** (four days) it is nothing with the plan's buy and a loss at the open; the strong ones
  alone and the $0.50 floor are worse. The one day with real BRKs: three trades, all stopped.
- **"The very first" at 04:00 is the delivery order:** 4 to 16 alerts arrive in the same five seconds (10 to 50 in the
  window). Each of those ties played alone, the 04:00 slots of the 1-minute days average +$3 where the first as
  received made +$131.
- **The replica on 1-minute candles** (POP and BRK, six days, 30 slots): +$7 on 21 trades with the plan's buy, −$265 on
  29 at the open; and its profit is the hindsight: the trades on stocks whose real alert came later 75% in profit,
  +$159; the others 23%, −$152.

**Read:** no edge in being first after the hour. What pays in those hours is the plan's own selection (pop size,
volume, the buy over the high), not the clock.

*A breakout that must prove itself first* (`pop_confirm_study.py <the helper's logs folder> [--from 2026-12-02]`;
12-08, the operator, after a paper day of five trades all over within four minutes of the buy, four of them stopped
(RIME +$22, FGL −$44, AURE −$39, JZ −$34, SPRC −$30): "working with first POP seems very dangerous. We need to find
better way avoiding such fake breakouts"). The real alerts that pass today's rules on the helper's candles, six days;
the level is the plan's trigger (1% over the POP candle's high), the window the alert's 15 minutes, the exit as set
(the 2-minute band); only the way in changes.

| The way in | Five a day | Every fill | Stopped (five a day) |
|---|---|---|---|
| as set: bought as the level trades | **+$763** (30 trades, 60%; hard +$546) | **+$440** (50) | 11 of 30 |
| a 1-minute close over the level, then the next open | +$222 (30, 43%) | −$16 | 15 of 30 |
| …bought only within 3% of the level | +$78 (23) | +$27 | 10 of 23 |
| two 1-minute closes over it | +$193 (28) | +$87 | 14 of 28 |
| a 3-minute close over it | +$42 (28) | −$58 | 15 of 28 |
| the retest: a limit at the level after it broke | +$291 (29, 52%) | −$64 | 13 of 29 |
| the retest held: back to it, then a close over it | −$27 (21) | −$83 | 10 of 21 |
| a second high after a close back under the level | +$120 (14, 57%) | +$120 | 4 of 14 |
| only when the level is within 5% of the alert's price | +$310 (30) | +$219 | 14 of 30 |
| only when the level trades a minute or more after the alert | +$147 (22) | +$81 | 9 of 22 |

- **Every way of waiting is behind.** A close over the level buys the same failures a minute later and the runners
  dearer; the retest misses the trades that never come back, which are the ones that pay. The same on 12-02 → 12-07
  alone (+$420 as set; the best of the others +$264).
- **The delta at the fill does not tell them apart** (`pop_fill_delta.py`, the 5-second candles of 21 real fills, three
  days and this one): losers were green as the buy filled as often as winners (GP, VRAX, CHGA, AURE; LICN and UPLD red).
- **What the replay leaves out, and it is this kind of trade:** when the minute opens over the buy's limit the model
  gives no fill, but a triggered stop-limit rests at its limit and fills when the price falls back to it. Eight such
  alerts in seven days; five would have filled resting, four of them at a loss or flat, −$88 (EHGO of 12-03 was one,
  in fact). A buy that has triggered and not filled within seconds is a buy of a breakout that is failing.
- **The paper days against the replay.** Full days in fact: 12-04 +$63, 12-07 −$1, 12-08 −$125. The replay of 12-04
  and 12-07 says +$56 and +$49: it does not know IB's refusals (FOFO, SXTC, today DPU, which the 5-second model makes
  +20%), the fills at the limit's top (FGL 1.17 for a 1.15 trigger), or the resting fills above. It is an upper
  bound, and three full paper days do not show the plan's edge yet.

**Read:** no entry rule in this data keeps the fakes out without losing the moves that pay; a stopped breakout is the
cost of being in the one that runs (11 stops in 30 trades and +$763 in the replay). The one change with a reason and a
count behind it is not letting a triggered buy rest at its limit.

*The white lines on 10-minute candles, Bollinger band 10* (`line10_study.py <the helper's logs folder> [--list P1]
[--only-check --check AUID:2026-12-08]`; 12-08, the operator, with 10-minute charts of EVRL 12-04 and AUID 12-08: "we
need to find a strategy which produces higher win-rate than ours … 10min candle's with BollingBands with length 10, red
candle's drop and pull back around its basis line and break out the level they dropped … I think we should measure white
lines not BRKs. Also, if it's needed we should wait longer for breakouts to be fired"; measured by a separate agent, its
numbers rerun). The script's own line machine (it matches `pinesim.simulate_brk` on all 3,375 BRKs) on 10-minute
candles built from the traded minutes, band 10 / 2 SMA; a buy stop at the level while the line stands; six days,
956 stock-days, counted only after the stock's first real POP alert of the day; one trade a stock at a time; $300, net.

| The buy | Five a day, as set | Every fill, as set | Every fill, all at +20% |
|---|---|---|---|
| W: every white line | 30 trades, 37%, −$70 | 364, 41%, −$1,193 | −$267 |
| P: the pullback came within 1% of the basis | 30, 40%, −$22 | 204, 42%, −$409 | +$216 |
| P: within 5% | 30, 37%, −$54 | 291, 42%, −$777 | +$126 |
| B: the script's BRK, purple | 29, 41%, −$193 | 105, 48%, +$11 | +$439 |
| the POP plan on the same days (the real alerts) | 30, **60%**, +$763 | 50, 46%, +$440 | +$295 |

- **No higher win rate.** 37 to 43% in profit for the lines, 41 to 48% for the purple BRKs, against the plan's 60% at
  five a day and 46% on every fill. The hard count is worse (W every fill −$2,080).
- **What the charts show is the look-ahead.** Bought at any time the lines make +$1,856; the 163 buys before the
  stock's first POP alert are 68% in profit (+$3,226) and are in the data only because the stock popped later; the 430
  after it lose $1,077. EVRL's own break of 1.05 at 14:04 came two minutes before its first POP alert of that day.
  On 534 stock-days with no POP alert (seen through the next day's file) 27% of the lines' buys are in profit.
- **A nearer target raises the win rate, of the plan more than of the lines.** +10% / −10%: the lines 52 to 60%, the
  POP plan 73% at five a day (+$328 where it is +$763 as set) and 58% on every fill. The highest cells of the lines are
  +10% with the stop under the pullback's low: 57 to 67% at five a day, +$61 to +$256, one family among fifty.
- **Waiting longer changes nothing** (6 / 12 / 30 / 60 candles: −$1,199 … −$1,193); without the ending at a close 3%
  under the basis it is worse (−$1,396 … −$2,264); carried over the night, the same.
- **10 minutes and length 10 are not special:** on 3, 5, 10 and 15-minute candles with the bands 10 SMA, 10 EMA and 20
  EMA the lines are in profit 34 to 42% of the time and negative on every fill in each cell.
- **Why not every broken line had a BRK** (EVRL 12-04, the replica draws the chart's lines at 1.05, 1.35 and 1.83): the
  script marks nothing outside 04:00-16:00 New York, a line does not live through the night, and a line ends at a
  close 3% under the basis or after 60 candles. The chart's lines fit the script's band at length 10 with its EMA
  basis, not the "BB 10 SMA" indicator beside it. AUID 12-08 had no candle file yet.

- **On the script's own band, and bought over the line** (`--basis ema --over 0|1|2`; the operator, with their
  settings and three of the listed trades on the chart: "we must enter when price breaks out the white line (maybe
  add +1% or +2%), not when white line appears"). The buy was at the break all along (a stop at the level); two of the
  listed lines (WFF 1.25, DFNS 1.46) were the SMA band's and are not drawn by the script, whose band on that chart is
  10 / 2 with an EMA basis. With that band, every white line bought at the line, 1% and 2% over it: five a day 33% /
  40% / 33% in profit, −$129 / +$19 / −$233; every fill 39% / 38% / 35%, −$1,159 / −$633 / −$1,360.

- **The volume, the band's width, the wick** (`line10_filter_study.py <logs> [--basis ema|sma] [--over N]`; the
  operator, with OXBR 12-07 and BYAH 12-02: "maybe we should add some conditions by volume data … maybe we should not
  enter if bb too extended, or price is breaking out huge wick"). The 305 buys on the script's own band, each with
  readings known before it fills; every fill, the exit as set (in profit, net; in profit at +10% / −10%):

  | The reading | The parts |
  |---|---|
  | $ a minute before the break | under $2K 40% −$556 · $2K-10K 46% −$29 · $10K-50K 38% −$177 · $50K+ 31% −$439 |
  | the push's volume against the 20 candles before | under 5x 37% · 5-20x 40% · 20x+ 39% |
  | the last candle against the pullback's volume | under half **49% +$263** (57% at +10/−10) · half to 1.5x 36% −$1,338 |
  | the band's half width | under 4% 44% +$45 (17% stopped) · 4-8% 37% · 8-15% 37% · 15%+ 38% (54% stopped) |
  | the level over the basis | under 5% 45% +$228 · 5-10% 44% −$58 · **10-20% 28% −$1,447, a loss on each of the six days** · 20%+ 43% +$31 |
  | the line's candle's upper wick | under 1% 40% · 1-3% 42% +$36 · 3-6% 35% −$583 · 6%+ 38% −$558 |
  | the pullback's depth | **under 5% 52% +$356** (57% at +10/−10) · 5-10% 38% · 10-20% 36% −$967 · 20%+ 38% |
  | the pullback's candles | 1: 40% · 2-3: 30% −$807 · 4-9: 48% +$332 · 10+: 46% |

  More volume is not better (the heaviest stocks are the worst part, and ZYN's +48% traded $600 a minute); an extended
  band and a long wick are the worse parts, as the operator thought (BYAH's 2.35 line: a wick of 19% of the price, 28%
  over the basis; but EVRL's 1.35, the pattern's own example, stood 30% over the basis with a 40% band). What holds on
  the other candles (5m, 15m, 3m) and bands and on both halves of the days is the shallow pullback, under 5% deep:
  52% in profit, +$356 on 46 trades (five a day 25 trades, 52%, +$113; 60% at +10/−10). No part reaches the POP
  plan's 60% at five a day, and conditions set together (volume, band, wick) are negative at five a day in every form
  tried.

- **On one-hour candles with a band of 20** (`line_tf_study.py <logs> --tf 60 --n 20 [--basis sma|ema|both] [--over N]
  [--carry] [--list W]`, any candle and length; the operator: "can we change timeframe to 1 hour and bb length to 20
  and measure it with the first version what I explained?"). Every white line: 36 trades on every fill, **53% in
  profit, +$211** (hard +$27); five a day 19 trades, 58%, +$127; 62 to 70% at +10% / −10%. It is not to be believed:
  - **the files cannot judge it.** A file holds the day and the day before, so a band of 20 hourly candles exists on
    527 of the 956 stock-days and from 07:00 New York at the earliest: every one of the 36 buys is after 09:30, none
    in the pre-market;
  - **and the late hours are a look-ahead.** A stock's candles are saved three hours after its last alert, so the
    afternoon is in the files only for stocks that alerted again (later that day, or the next day, whose file holds
    it): 35 of the 36 buys are on such stocks. The buys within two hours of the stock's latest alert, whose aftermath
    is there whatever came later: 12 trades, 42% in profit, −$39; the other 24: 58%, +$250;
  - **and it is one cell.** 60m / 10: 44%, −$200; 30m / 20: 44%, +$72 (hard −$602); 45m / 20: 41%; 90m / 10: 46%;
    120m / 10: 39%. First three days 61%, last three 38%.
  What it would take: the helper keeping a stock's candles to the day's end and for five days back, whoever alerts
  again; then a week of them.

**Read:** not a higher win rate, and no profit after the stock is known to be moving. The one lever on the win rate
found here is the target's distance, which the plan already has (`takeProfitPct`), at the price of over half its
replayed profit.

**The first white line of a stock's day, bought only when its volume is high** (`first_line_study.py <candles> --pops
<real_pops.csv> [--hard]` and `first_line_open_study.py --days <ticker_days.csv> --cache data/yahoo1m_v [--fetch] --pops
… --tws <candles>`; 12-06, the operator: "what if we enter only for the breakout of the 1st white line for the session,
only if the ticker's volume data is high?"). A buy stop at the line (also 1% and 3% over it), resting until the line
goes without a break or a second line appears; one buy a stock a day; $300, net.

*On the helper's candles* (five days, 613 stock-days with a POP alert), the first line that appears after the stock's
first POP alert, bought at the line:

| | Buys | In profit | +20% / −10% | +10% / −10% | +20% / −20% | +30% / −20% |
|---|---|---|---|---|---|---|
| 3-minute: every line after the first POP | 650 | 35% | −$2,570 | −$2,992 | −$323 | +$9 |
| **3-minute: the first line after the first POP** | 261 | 33% | **−$1,741** | −$1,472 | −$660 | −$1,122 |
| …a random minute after that line (a trade) | 1,355 | 31% | −$3.83 against the line's −$6.67 | | | |
| 10-minute: every line | 279 | 34% | −$1,350 | −$1,481 | −$468 | −$221 |
| **10-minute: the first line after the first POP** | 174 | 39% | **−$309** | −$402 | +$181 | −$412 |
| …a random minute (a trade) | 1,150 | 35% | −$1.57 against −$1.78 | | | |

1% and 3% over the line read the same (3-minute −$970 / −$876, 10-minute −$150 / −$924 with +20% / −10%); the hard count
is worse (3-minute −$2,169). By volume, in thirds of the 3-minute buys at the line (+20% / −10%): the dollars traded in
the day up to the line, under $64K 18% in profit and −$14.68 a trade, the middle −$2.49, $452K and more 40% and −$2.84;
the push's biggest candle in dollars −$11.73 / −$4.94 / −$3.34; the dollars a minute before the buy −$12.04 / −$5.08 /
−$2.88; the push's candle against the 20 before it (the script's `pvol`) and the shares against the day before sort
nothing. **Thin stocks are the worst; high volume brings the first line to about even, not to a profit.** The purple
test (push 10%+, 5×, up 20%+): 82 buys, 39%, −$340.

*What the files cannot say.* The day's first line whether it came before the POP or not: 403 buys, 55% in profit,
+$4,547 on 3-minute candles, all of it from the 311 lines that came before the POP (62%, +$5,252). The stocks are in
the files because they popped later that day, so this is the chart's own picture (a line before the run, seen after the
run) and no result.

*On the whole watchlist* (`first_line_open_study.py`): the list as of the night before each day (`screener_ticker_days`:
up 30%+ in the 90 days before, or 20%+ in the 5 days before; 929 to 997 stocks a day, 96% of the stocks that popped are
on it), Yahoo's one-minute candles for 1,004 of 1,036 stocks, 3,380 stock-days traded. Yahoo has a third of the helper's
premarket candles (44K against 133K one-minute candles on the same stock-days) and no premarket volume, so the two
sources agree on the day's first line on 125 of 484 stock-days and the fair rows are **the lines drawn 09:30–16:00**;
where they agree on the line, they agree on the trade (+$2.54 and +$3.28 a trade). The same cut A on Yahoo's candles:
208 buys, 31%, −$1,580, against the files' 261, 33%, −$1,741. The first line drawn in regular hours, bought at the line,
3-minute candles, +20% / −10%:

| | Buys | In profit | Net | A trade |
|---|---|---|---|---|
| every stock of the list, no gate | 1,125 | 29% | −$5,400 | −$4.80 |
| …that got a POP alert that day (hindsight) | 176 | 36% | −$542 | −$3.08 |
| …that got none (the kind the files never held) | 949 | 28% | −$4,858 | −$5.12 |
| **the stock up 10%+ as the line appears (the script's gainer gate)** | 175 | 33% | **−$1,425** | −$8.14 |
| …up 20%+ | 49 | 27% | −$698 | −$14.24 |
| …a random minute after the line, the same stocks | 1,566 | 32% | | −$6.04 |
| gated, $247K+ traded since 09:30 (the highest third) | 59 | 36% | −$512 | −$8.68 |
| gated, $1M+ traded since 09:30 | 24 | 38% | −$135 | −$5.63 |
| gated, the day's shares 1× the whole day before and more | 58 | 31% | −$593 | −$10.22 |
| gated, 3× and more | 23 | 39% | −$128 | −$5.58 |
| gated, up 20%+ and $1M+ | 10 | 30% | −$74 | −$7.39 |

With +20% / −20% the gated row is −$650, with +30% / −20% −$370; 1% over the line −$1,080, 3% over −$1,112; on
10-minute candles −$1,038 (157 buys, 34%); the hard count −$1,490. No third of any volume reading is in profit with
+20% / −10%. **Read:** the first white line's break is not an entry on these five days, with or without high volume: it
does no better than a random minute in the same stocks, and the stocks that never popped (which the saved candles
could not show) lose a little more than the ones that did. What makes it look good on a chart is that the chart is
opened after the stock has run. Five days, one market; the stored BRK rows (`brk 1`, `pvol`, every watchlist stock)
will grade the same question on real alerts.

**The Watch-only run's day report** (`watch_report.py <the helper's log of the day>`; since
2026-11-30, when the operator put the helper on Watch only to "collect more data, the data which
can help us build proper conditions and pick high quality moves"). It reads the helper's
`auto_decision` lines (`tools/tws-bridge/logs/<New York date>.jsonl`: one per yellow POP, with
`price`, `ran_pct`, `vol_x`, `rvol1` / `rvol5` (the script's RVol), `bb_w` / `bb_over`,
`on_list`, `list_rvol1` and what the helper decided), takes the day's 1m candles from Yahoo and
replays the file's rule on each POP, the skipped ones too: the buy stop +7% for five candles,
then the exit. Tables: by decision (what each rule kept out), by range, by the script's RVol 1m,
by the band's width. It needs no export and no `duckdb`, and prints nothing of the helper's
token. Its numbers are before commission, assume a fill at the trigger, and stand on Yahoo's
candles (in the pre-market those carry prints TradingView does not show and no volume). The
first day (11-30, to 11:03 New York): 53 yellow POPs, 10 "would buy", two fills (MNDR +1.8%,
SLGL +70.8%: one runner is the day), every skipped group negative, RVol 1m 2,500%+ and a narrow
band the better groups with that runner in both. What the log does not hold: the spread at the
alert, the POP candle's volume in shares or dollars, and for a stock off the Momentum list its
float, day's change and news (the feed carries those for list stocks only); the gray POPs are
in the log by name only and in `tier_events` with every reading.

**The BK after a yellow POP, at the bounce's close and at the touch of the line** (`--backs`, and
`pop_live_study.py` section 4c; the operator, 11-30: "to measure BKs which are after the yellow
POP, with the same settings and conditions", then "can we make it work as a pullback, so fire bk
when price touches the line, not when candle closes"). For every yellow POP, on the same candles:
the script's BACK (a low within 1% of the basis, then a green close above it with the basis
rising and the MACD green, within 20 candles and before a close under the basis; bought at that
close), and the touch (the first candle after the POP whose low reaches the basis as the candle
before left it, with the 1% or without; bought there, inside the candle: its low is asked
against the stop, its high is not counted). The file's exit, ranges and conditions (read at the
POP); a range is asked of the signal's candle. A touch follows 95% of yellow POPs, a median 4 to
7 candles later and 5% under the POP's price; a bounce's close follows 28–39%.

As set (both conditions and the band limit), period A / period B, then the real alerts of 11-27
(before commission, one day):

| | trades | in profit | avg | 30 days after commission | 11-27 real: trades, in profit, avg |
|---|---|---|---|---|---|
| the POP, buy stop +7% (what it does) | 10 / 19 | 90% / 37% | +30.8% / −4.9% | +$1,887 / −$232 | 5, 100%, +3.5% |
| the BK at the bounce's close | 7 / 17 | 57% / 53% | +2.8% / +1.2% | +$81 / +$18 | 6, 50%, −1.6% |
| the BK at the touch, 1% above the line | 21 / 69 | 52% / 41% | −0.5% / −2.6% | −$203 / −$502 | 15, 67%, +1.3% |
| …at the line itself | 18 / 56 | 61% / 39% | +0.5% / −3.6% | −$67 / −$533 | 10, 70%, +3.6% |
| …the touch, stop −5% | 21 / 69 | 33% / 32% | +0.2% / −0.8% | −$110 / −$236 | |
| …the touch, out at a close under the line | 21 / 69 | 33% / 23% | +0.5% / +0.0% | −$60 / −$105 | 15, 27%, −0.6% |
| …the touch with the buy stop +7% above it | 6 / 15 | 50% / 47% | +1.8% / −4.5% | +$35 / −$171 | 4, 25%, −2.9% |
| the touch on tickers the POP buy did not trade | 13 / 50 | 38% / 44% | −4.9% / −0.9% | −$498 / −$175 | 10, 60%, +1.9% |

Without the band limit and without any condition the order is the same: on the replica the
touch is about break-even before commission and loses after it in both periods (a touch comes
after nearly every POP, so buying it is buying every POP 5% lower, the ones that fall straight
through included: half are stopped out); the bounce's close is the steadier BK and earns next to
nothing; nothing comes near the POP's waiting buy in period A. On the one real day the touch
did better than on the replica (every yellow alert inside the ranges: 32 trades, 72% in profit,
+1.2%; at the line itself 27, 78%, +4.5%), on a day when everything paid. Cautions: Yahoo's
pre-market candles carry prints TradingView does not show (MNDR 11-27: a low 25% under the POP
a minute after it, which the study reads as a touch and a stop), and "20 candles" on Yahoo's
thinner pre-market is longer in minutes than on the operator's chart. The touch does not exist
as an alert, so there is no real signal to grade: building it as an option on the BACK is how it
would be graded.

**The band again** (tables 18–19; the operator, with seven 1m charts carrying the whole band:
"I'm sure BB can provide good enter and exit signal … what could you suggest me?"). What those
charts show, three times over: the POP candle closes over the upper line; the trades that pay
then walk up that line close after close (RETO, MNDR, NIVF) and the walk ends with the first
close back inside; after it the price goes to the middle line, and a close under the middle
line is the end of the move; and the clean ones come out of a band that was narrow and flat.
Each of the three put to the rule as set (buy stop +7%, a quarter at +10%, the stop to the
entry at +10%), Yahoo's candles (19 days, 40 trades; the band there is the chart's own) / our
candles (76 days, 125 trades; a band of our snapshots, of the minutes on our screen only):

| what is left after the take-profit goes | in profit | avg | without its best 3 |
|---|---|---|---|
| as set: it trails 20% | 55% / 46% | +8.5% / +3.4% | +0.1% / +0.1% |
| at the first close back under the upper line | 60% / 48% | +3.4% / +1.6% | +1.0% / +0.8% |
| at a close under the middle line | 55% / 48% | +5.7% / +3.5% | −0.9% / −0.1% |
| the first band rule (all out at a red close under the line) | 52% / 43% | +5.0% / +1.4% | +0.6% / +0.3% |

The way out by the band is the steadier one and the poorer one, as it was before: it gives the
runner back sooner than the trail does. The middle line as the exit is the trail by another
name. With both conditions on, the first band rule reads 67% in profit, +10.6% a trade and both
halves positive on Yahoo's candles (18 trades), against +14.3% and one half as set.

| the band before the pop (Yahoo's candles) | trades | in profit | avg | by half |
|---|---|---|---|---|
| narrow: under 6.8% from upper line to lower, three candles before | 14 | 64% | +26.1% | +29.7% / +13.0% |
| middle | 14 | 64% | +1.9% | +4.4% / +0.5% |
| wide: over 9.6% | 15 | 33% | −4.9% | −4.0% / −5.6% |
| the POP candle closes over the upper line | 31 | 55% | +11.5% | |
| …at or under it | 10 | 50% | −2.9% | |

That is the band as a filter, and it is the part worth following: a pop out of a narrow band
pays, a pop inside a band already wide loses in both halves, and a POP candle that does not
close over the upper line loses (that last one in both samples: +3.8% against −0.9% on ours).
Our own candles do not show the width's order (narrow +6.1%, middle −2.5%, wide +5.4%), and they
cannot: their band is not the chart's. Fourteen trades a group. To be read again on the real
alerts as they come (the readings can be taken off the candles afterwards; a rule in the
automation would need them in the alert).

**News at 18:00 the operator's time** ("too often news comes at 18:00"). So it does: of the
articles on these stocks, 10% are published in the half hour from 08:00 New York, 9% from 08:30,
8% from 09:00, 9.5% from 16:00. The rule as set on alerts of 08:00–09:30: 7 trades, 5 in profit
/ 16 trades, 44%, +3.4% (08:00–08:30 alone: 6 trades, 5 stopped out; 08:30–09:30: 10 trades,
60%, +7.5%). Too few to say; a range there would be a paper experiment like the other two.

**From here** the real alerts accumulate by themselves (every POP alert is stored with its
readings) and Yahoo keeps 1m candles for 30 days: run `export-pops.sql` and this script again
every week or two (`--candles data/yahoo1m` keeps what was fetched), and the questions of the
sections above can be asked of the real signal. Table 4 lists every trade with its times, to look
up on a chart. Table 2b (since 2026-11-29) reads the Bollinger band at each real alert off the
candles: how wide it stood three candles before the POP candle, and where the POP candle closed
against the upper line, with the cuts of table 19 fixed (narrow under 6.8%, wide over 9.6%). It
is the check of the filter kept in `docs/vwap-setup.md` §22.12; the settings of the operator's
file are given on the command line (`--off 7 --half 10 --lock 10 --portion 0.25 --ranges
"04:00-05:00,07:00-09:30,09:30-16:00"`). On the one session there is (11-27) the groups have
four or five trades each and say nothing yet. What it asks for is more days of true candles: the study can be run again as they
accumulate, the cached weeks staying in `data/yahoo1m/`.

## How a slice of seconds is counted as bought or sold (`delta_rule_study.py`, 2026-12-09)

The operator, of `rvol-delta.pine`'s pane under a 1-minute chart of NIVF, where a minute that rose 12% on its heaviest
volume was drawn as a sliver (a net of about 2% of the volume): "is it ok that green column is too small against the
big grey column?" The indicator cannot see which side of the bid and ask a trade hit: it counts each slice of seconds
whole as bought or as sold. Three rules on the helper's saved 5-second candles (`logs/candles-5s/`, an hour around 65
POPs, 3,465 one-minute candles; "busy" = the top fifth of a file's minutes by volume, 718 of them, median 12 slices
and 137 trades a minute). Each cell: the median share of the minute's volume on the side the minute moved to / how
often the share is on that side / how often it is under 10% either way.

| the busy minute moved | n | own open (TradingView's CVD, v1–v3) | slice before (v4) | split by the slice's range |
|---|---|---|---|---|
| up 5% or more | 105 | +37% / 90% / 12% | **+40% / 92% / 8%** | +25% / 85% / 26% |
| up 2% to 5% | 94 | +29% / 86% / 18% | +33% / 86% / 14% | +25% / 81% / 26% |
| within 0.5% | 89 | −4% / 48% / 20% | −8% / 42% / 20% | 0% / 51% / 24% |
| down 2% to 5% | 110 | +27% / 77% / 12% | +27% / 85% / 8% | +28% / 84% / 14% |
| down 5% or more | 100 | +32% / 83% / 14% | +37% / 86% / 15% | +28% / 80% / 23% |

The share's correlation with the minute's move (clipped at ±10%): 0.51, **0.56**, 0.47.

- **A sliver on a strong minute is a known face of the method, not a fault of the drawing.** By TradingView's rule
  about one busy minute in eight that rose 5% or more nets under 10% of its volume. A minute that dips on volume and
  then runs (NIVF's had a lower wick, and the running delta stood a sixth of the volume on the sold side before it
  came back) nets small by any rule.
- **Judging a slice against the slice before it is a little better** and is `rvol-delta.pine`'s rule since v4: a slice
  that opens on a jump and gives a little back counts as bought, where its own open and close call it sold. Fewer
  slivers on rising minutes (8% against 12%), the right side as often or more often in all four groups, a higher
  correlation. Splitting each slice by its range is worse than both.
- **Limits.** There is no true side in this data, so this grades agreement with the price, which the second rule has
  partly by construction; the slices are 5 seconds, the indicator's 1 second, where more slices hold a single trade and
  the two rules agree on those. The minutes are around POPs only.

## Does the delta pane say where the price goes next? (`delta_turn_study.py`, 2026-12-09)

The operator had asked of the RVol pane "Can I use them to identify price changes?", and `rvol-delta.pine` then showed,
on NIVF, a red diamond at 15:31 with the price at 0.65, the 5-minute line red from there on, and from 15:39 a fall to
0.45. One chart. The same rule on every hour of 5-second candles the helper has saved (66 hours around POPs it bought or
would have bought; "hot" = the top fifth of the file's minutes by volume and of its 5-minute sums; the v4 slice rule).
The close of the candle → the close 5 and 10 minutes later: median / share that went down.

| | n | after 5 min | after 10 min |
|---|---|---|---|
| **red diamond** (a hot candle sold by 30%+ of its volume after 5 minutes of net buying) | 58 | −1.0% / 59% | −2.5% / 61% |
| other hot candles after 5 minutes of net buying | 212 | −2.9% / 70% | −4.9% / 77% |
| **green diamond** (the mirror) | 31 | −2.3% / 74% | −4.3% / 73% |
| other hot candles after 5 minutes of net selling | 139 | −1.7% / 64% | −1.6% / 62% |

| every hot candle, by its own net share | n | after 5 min | after 10 min |
|---|---|---|---|
| sold 30%+ | 124 | −0.8% / 55% | −1.2% / 58% |
| sold 10–30% | 91 | −2.6% / 63% | −3.4% / 70% |
| within 10% | 72 | −3.2% / 71% | −4.7% / 76% |
| bought 10–30% | 76 | −2.9% / 74% | −5.1% / 78% |
| bought 30%+ | 97 | −2.3% / 73% | −3.8% / 74% |

| every hot candle, by the 5 minutes' net share up to it (the line) | n | after 5 min | after 10 min |
|---|---|---|---|
| sold 30%+ | 39 | −1.5% / 63% | −0.5% / 53% |
| sold 10–30% | 93 | −1.0% / 55% | −1.2% / 60% |
| within 10% | 150 | −2.0% / 66% | −3.9% / 71% |
| bought 10–30% | 125 | −3.2% / 76% | −5.5% / 84% |
| bought 30%+ | 53 | −1.3% / 63% | −1.6% / 62% |

- **No: the pane does not say where the price goes next, and read as a signal it points the wrong way.** After a red
  diamond the price fell less than after an ordinary hot candle in the same place; after a green one it fell more.
  Hot candles that were net sold were followed by the smallest falls, hot candles that were net bought by the largest.
  With 50% in the 30%'s place the picture is the same (39 red: −1.6% after 10 minutes; 19 green: −3.7%).
- **Why.** In the hour around a POP these stocks mostly fall whatever the tape says: about 7 hot candles in 10 are lower
  ten minutes later. The delta shows what has just been done. Net buying on hot volume is the push itself, and the push
  is what fades (the same finding as "buying the pop's own candle loses"); net selling is a dip that has already
  happened.
- **So** the indicator is a picture of the minute, not a forecast. NIVF's fall after its red diamond is one case of the
  61%. The diamonds, named "sellers took over" and "buyers took over", claim more than the data gives.
- **Limits.** Hours around POPs only (5 minutes before the alert to 55 after), which is a fading sample by its nature;
  66 hours, overlapping windows inside each; 5-second slices and a relative "hot". It says nothing of a quiet stock or
  of the first minutes of a move the helper never saw.

## One day of the plan from the helper's log (`pop_day_replay.py`, 2026-12-09)

The operator, trading by hand with the helper on Watch only (a paper day of −$16 on five stocks at 19:44 Tashkent):
"Let's simulate today's POP trading by helper logs". `pop_day_replay.py <logs> --day <day>` reads the day's
`auto_decision` lines (the POPs the helper passed, with the alert's second and the POP candle's high), plays the plan's
buy **by the seconds** on the 5-second candles the helper keeps around every POP it passes (the stop triggers at the
first trade at or over its price, fills at the first trade inside its limit, and is cancelled when none comes within
15 seconds: `auto.entryUnfilledSec`), and the exit as set on the one-minute candles (all at +20%, stop −10%, kept over
the 2-minute band). A stock with no candles saved yet is listed as not known. One-minute candles alone get the buy
wrong where a minute opens over the limit and the price comes back into it seconds later (GOVX below read "never
bought" by the minute).

12-09 as of 19:50 Tashkent (the pre-market; the alert is on **1-minute candles** since that morning, the rule's numbers
were chosen on 3-minute alerts):

| | |
|---|---|
| POP alerts the helper judged | 40 |
| skipped | 13 under $0.50, 10 the pop under 12%, 5 list RVol 1m under 12,000%, 2 spread over 5% |
| passed | 10 |
| …never bought (the price did not trade 1% over the POP candle's high in 15 minutes) | 5: JTAI, GMEX, WETO, DPU, CHSN |
| …bought | 2: OMSW 14:03:50 at 2.272, stop 14:05, −$35; GOVX 16:27:20 at 3.785, stop 18:12, −$35 |
| …not known yet (no candles saved) | 3: HUBC 19:16, MYSE 19:22, DTSS 19:46 |
| the plan so far | 2 trades, 0 in profit, **−$69** |

Against the operator's own trades of the same hours (−$16: AUID −42, FFAI +9, MOBX +21, NIVF +37, OMSW −41): their
three winners were stocks the helper's rules skip (NIVF and FFAI under $0.50, MOBX under the RVol floor), their loser
AUID was skipped too (RVol), and OMSW lost for both. On 1-minute alerts the POP candle's high is mostly a spike well
over its close (JTAI 1.18 against 0.90), so the buy 1% over it rarely triggers: 5 of 7 did not. One morning; rerun
after the close for the day.

## The POP candle's own delta as a filter (`pop_delta_share_study.py`, 2026-12-10)

The operator, with `rvol-delta.pine` under 3-minute charts of NIVF (+25% on its POP candle, ran on), MYND (+100%, ran
on) and CODX (+2% on its BRK candle, fell back): "any breakout whose delta percentage is less than 20%, mostly fails".
Asked of every POP the helper passed that it kept 5-second candles for (12-03 → 12-09, 72 POPs; 61 on 3-minute candles,
11 on 12-09's 1-minute ones). The POP candle's net as a share of its volume, by the indicator's rules (v4's slice rule,
v8's cross) on 5-second slices where the indicator has 1-second ones.

| 3-minute POPs | n | next 15 min: high / low / where it stood | +10% first | −10% first | the plan: bought, won, net |
|---|---|---|---|---|---|
| the candle's net **under 20%** | 27 | +6.4% / −8.5% / −5.1% | 33% | 37% | 7, 57%, **+$72** |
| **20% or more** | 34 | +5.4% / −7.6% / −3.9% | 24% | 29% | 16, 38%, **−$5** |
| sold (under 0%) | 11 | +7.5% / −8.7% / −3.0% | 36% | 27% | 3, 67%, +$77 |
| 0% to 20% | 16 | +5.6% / −8.4% / −6.3% | 31% | 44% | 4, 50%, −$5 |
| 20% to 40% | 16 | +4.9% / −5.9% / −4.1% | 25% | 25% | 6, 50%, +$88 |
| 40% to 70% | 10 | +6.3% / −6.6% / −0.8% | 20% | 20% | 6, 33%, −$46 |
| 70% or more | 8 | +5.9% / −10.3% / −5.9% | 25% | 50% | 4, 25%, −$47 |

(the plan: the buy 1% over the POP candle's high played by the seconds, all at +20%, stop −10%, $300, net.)

- **The line does not hold on the helper's POPs.** The POPs under 20% did no worse in the next 15 minutes and a little
  better under the plan; the most one-sided candles (70% or more) did worst. By day it flips: 12-03 under +$69 / over
  −$145, 12-07 under −$36 / over +$171. The runs it would have cut: LICN (−43%, then +91%), QXL (−9%, +80%), DPU (+5%,
  +58%), IZM (−23%, target); the failures it would have kept: PAVS +71%, GP +68%, EZGO +76%, JZ +86%, FGL +56%, all
  stopped.
- It agrees with `delta_turn_study.py`: a candle bought hard on hot volume is the push itself, not a promise.
- **Limits.** 61 POPs and 23 trades over four days; 5-second slices, so the number is close to the pane's and not the
  same; only POPs the helper passed ($0.50 or more, a pop of 12%, the RVol floor), so NIVF and the BRK marks of the
  operator's three charts are not among them. A BRK's candle is not measured here.

### The candle the buy filled in, and every breakout candle (the same day)

The operator, shown that table, with a 3-minute chart of NXL whose push candles were net sold and fell back: "but, its
somehow helping to filter weak enters". The first table asked the question of the POP candle, which is over by the time
anything is bought; a hand trader reads the pane on the candle they enter in, and their word was "any breakout". Two
more readings from the same script.

**1. The candle the buy filled in** (its net as it stood at the fill's own slice, and for the finished candle):

| | n | won | net |
|---|---|---|---|
| the plan's replayed buys, at the fill: under 20% | 5 | 60% | +$56 |
| … 20% or more | 18 | 39% | +$11 |
| … the finished candle: under 20% | 14 | 36% | −$62 |
| … 20% or more | 9 | 56% | +$129 |
| the paper account's 20 real buys (before commissions), at the fill: under 20% | 10 | 20% | −$137 |
| … 20% or more | 10 | 40% | +$6 |
| … the finished candle: under 20% | 15 | 33% | −$100 |
| … 20% or more | 5 | 20% | −$31 |

Mixed: the real buys at the fill and the replay's finished candle lean the operator's way, the other two do not, and
one trade moves any row. A buy stop fills on an uptick in the candle's first seconds, so "at the fill" is often one or
two slices (±100%).

**2. Every breakout candle of the saved hours**: a green 3-minute candle (six slices or more) that closes over every
high before it in its hour, by its own net; from its close.

| the breakout candle's net | n | next 15 min: high / low / where it stood | higher 15 min on | back under the level it broke | +5% first | −5% first |
|---|---|---|---|---|---|---|
| **under 20%** | 9 | +2.0% / −11.2% / −5.8% | **0%** | **78%** | 22% | 67% |
| **20% or more** | 14 | +4.3% / −5.3% / −2.0% | **36%** | **36%** | 57% | 36% |
| sold (under 0%) | 4 | +1.8% / −10.2% / −7.0% | 0% | 100% | 0% | 75% |
| 0% to 20% | 5 | +6.2% / −11.2% / −4.8% | 0% | 60% | 40% | 60% |
| 20% to 40% | 6 | +5.3% / −9.0% / −2.7% | 33% | 33% | 67% | 33% |
| 40% or more | 8 | +3.8% / −4.1% / −1.7% | 38% | 38% | 50% | 38% |

A looser breakout (`--back`): over the highs of the 5 candles before, 40 candles: under 20% 15 candles, 13% higher,
60% back under, −5% first in 60%; 20% or more 25 candles, 36% / 36% / 32%. Over the 3 candles before, 61 candles:
27% against 34% higher, 54% against 40% back under, and 12-08 turns the other way.

- **On breakout candles the operator's line holds in direction**: not one of the nine under 20% stood higher fifteen
  minutes on and seven were back under the level; of the fourteen at 20% or more five stood higher and five were back
  under. The clearer the breakout, the wider the gap; on any small new high it mostly closes.
- **It reads as a "no", not as a "yes"**: a breakout candle bought by 20% or more still stood lower fifteen minutes on
  in about two cases of three (median −2%), which is `delta_turn_study.py`'s finding again. A low number is a reason to
  skip; a high one is not a reason to buy.
- **Why the first table missed it**: the POP candle is the push off a quiet base and its side says little; the candles
  the operator points at are later pushes to a new high, where a thin net means the high was made without buyers.
- **Limits.** 23 candles (40, 61) from 16 (26, 33) stock-days over four days, all in hours around a POP the helper
  passed; 5-second slices; the number is the finished candle's, so it is known at the candle's close and the outcome
  is counted from there. Nothing is built on it: the helper keeps saving these candles, so the table is rerun as they
  accumulate.

## A 1-minute POP entered by its candle's delta (`pop_delta_entry_study.py`, 2026-12-10)

The operator's rule, after the breakout-candle table: "1 min tf chart, when yellow POP closes we check it's green delta
and if it's greater than 20% we try to enter as we do now, otherwise we wait for the green candle to get a green +20%
delta but above the pop price and enter there with the current rules", and, shown a first run that had read "above the
pop price" as the POP's close: "the second +20% delta candle must break out the alert candle (above the wick)".

**Three things the first runs had wrong, each found by the operator on the chart.**
1. *The replica's POPs.* The 1-minute POPs are a replica (the script's POP rule on TWS's 1-minute candles, inside the
   helper's saved 5-second hours). TWS gives a candle for every minute, the empty ones too (71% of the saved candles); a
   chart has none for a minute without a trade, so the script's volume test runs over traded minutes. Left in, they
   turn gray POPs yellow (SAIQ 12-03 14:04: 21.3x with them, 11.5x without). `traded()` drops them, and `load_all()`
   gives each stock every saved day before (one file a stock-day could be the one without the day before). Against
   12-09's real 1-minute alerts: 51 of 56 found at the same minute, 5 extra. **The earlier replica studies on the
   helper's candles (`bk_tf_study.load`: `bk_tf_study`, `bk_close_study`, `pop_tf_study`, `pop_break_study`,
   `pop_break_exit_study`, `pop_waiting_study`, `pop_later_study`, `pop_early_exit_study`, `pop_htf_study`,
   `pop_wick_study`, `first_of_hour_study`) have the empty-minute fault and are not rerun**; the studies on the helper's
   real alerts do not make POPs and are not touched.
2. *The delta.* Five-second slices do not stand in for the pane's one-second ones: APUS 12-03 17:45 read +19% here and
   −9% on the chart, MYSE 12-09 19:21 −2% and +31%. So the pane's own number was read on TradingView for every POP
   (`pane_delta_probe.pine` through the MCP, one run a POP: the POP candle and the 19 minutes after; it gives −8.6 and
   +30.6 for those two) and kept in `pane_delta_1m_2026-12-10.json` (`pane_delta_read.py` unpacks a run). Over the 39
   POPs the stand-in is off by a median 23 points and puts 11 on the wrong side of 20%. Where one print holds over half
   of a candle's volume the pane leaves it out on a hot candle (1,000% of a normal one): hot is estimated from TWS's
   volume (`--cross hot`; it agrees with the two real alerts that carry an RVol, GOVX 154% and ERNA 36,101%).
3. *The rule.* The candle waited for must close over the POP candle's high (`--brk close`), not only over its close.

**The rules**, on the same 39 POPs ($1 or more, a pop of 12% or more, 04:00–16:00 New York, five days): *the plan* (buy
stop 1% over the POP candle's high for 15 minutes, cancelled when triggered and unfilled for 15 s, no buy when the
trigger is over 5% from the alert's price; +20% / −10%; $500, net); *by the delta* (the POP candle's net at 20% or
more: the plan's buy; under it: the first green candle of the next 15 minutes with a net of 20% or more that closes
over the POP candle's high, then the entry); *skip* (under 20%: nothing). "Enter there with the current rules" is read
two ways: a buy at that candle's close (a limit 1% over it, filled within 15 s and never under the close), or the
plan's buy stop 1% over that candle's high with the 5% rule.

| | trades | won | net | 12-03 | 12-04 | 12-07 | 12-08 | 12-09 |
|---|---|---|---|---|---|---|---|---|
| the plan | 15 | 60% | **+$438** | +199 | 0 | +159 | −59 | +139 |
| by the delta, bought at the breakout candle's close | 14 | 64% | **+$530** | +179 | +111 | +159 | −59 | +139 |
| by the delta, a buy stop over the breakout candle's high | 11 | 55% | **+$224** | +81 | 0 | +159 | −59 | +42 |
| skip under 20% | 9 | 56% | **+$184** | +139 | 0 | +61 | −59 | +42 |
| first four fills a day: the plan / bought at the close | 12 / 13 | | +$457 / +$588 | | | | | |
| 04:00–07:00 New York (16 POPs): the plan / at the close / over the high / skip | 8 / 7 / 6 / 5 | | +$299 / +$374 / +$277 / +$179 | | | | | |

- **Bought at the breakout candle's close, the rule is ahead of the plan by $92, on four trades.** Of the 16 POPs under
  20% the plan bought six. The rule drops two of them, both stopped (LGHL −$75, APUS −$59: no bought candle ever
  closed over the POP's high); re-enters four on a breakout candle one to three minutes later (LICN +$97, SXTC +$98 and
  ERNA +$97 as the plan; GP −$58 where the plan made +$96, bought 14% higher); and adds FOFO (+$111), whose first buy
  had triggered and been cancelled.
- **As a buy stop over that candle's high it is behind.** A breakout candle is a tall one: the stop over its high
  stands more than 5% from its close (LICN: three candles in a row) or buys the top (GP, stopped).
- **Skipping the thin POPs without the wait loses the most**: the plan's six trades in them made +$255 (four targets).
  The POP candle's own delta does not say which POP fails; the wait for a bought breakout is what sorts them.
- It does not hang on the numbers: a cut of 0% to 30% and a wait of 5 to 30 minutes give the same trades (every thin
  POP the plan bought was net sold, and the breakout came within four minutes or not at all). A candle that only trades
  over the high, or only closes over the POP's close, does worse (+$410, +$450); with the big prints always counted
  +$684, never counted +$528.
- **Limits.** Fourteen trades; the difference is two stops avoided, one trade added and one lost. A replica on TWS's
  minutes inside hours chosen because a POP the helper passed stood there (stocks that did move), so the level flatters
  every row and only the comparison counts. No list-RVol and no spread test. A buy at a close is taken as filled at the
  close or the first print over it; a thin stock's ask can stand further off.
- **The two entries side by side (`--entries`; the operator: "we need to compare both and choose the better one").** The
  same breakout candle (green, a net of 20% or more, closing over the POP candle's high, the first after its POP, one a
  stock a day) entered each way, the same exit:

  | | candles | entry | filled | won | net | a candle |
  |---|---|---|---|---|---|---|
  | after a POP under 20% (the rule's own cases) | 5 | at the candle's close | 5 | 80% | +$346 | +$69 |
  | | | stop 1% over its high, 5% rule | 2 | 50% | +$40 | +$8 |
  | | | stop 1% over its high, no 5% rule | 3 | 67% | +$138 | +$28 |
  | after any POP | 14 | at the candle's close | 14 | 57% | +$361 | +$26 |
  | | | stop 1% over its high, 5% rule | 7 | 57% | +$128 | +$9 |
  | | | stop 1% over its high, no 5% rule | 9 | 67% | +$323 | +$23 |
  | after any POP, the delta not asked | 16 | at the candle's close | 14 | 43% | +$46 | +$3 |
  | | | stop 1% over its high, 5% rule | 8 | 50% | +$71 | +$4 |
  | | | stop 1% over its high, no 5% rule | 9 | 56% | +$169 | +$11 |

  Where both fill it is the same trade with the same end, the stop's buy a median 1.5% higher (7 candles: +$135 at the
  close, +$128 over the high). The difference is the candles only the close buys: seven, four of them winners, +$227
  (LICN, FOFO, VEEA and ERNA taken; PARA, EHGO and GDHG lost). What costs the stop is the 5% rule, which a tall breakout
  candle fails (LICN, VEEA, GDHG): without it the stop is level with the close (+$323 against +$361, fewer trades, a
  higher share of winners). **So: the buy at the close, or the stop without the 5% rule; not the stop with it.** And the
  close is only good on a bought candle: without the delta asked it wins 43% (+$46; with the floor at $0.50, 22 fills,
  36%, −$131), which is the operator's point about the delta from the other side. Fourteen candles, five of them the
  rule's own.
- **The close is for the breakout candle, not for the POP candle itself (`--popenter close`; the operator: "how is 'at
  the close' entry compared to our current POP rule?").** The rule as stated (a POP at 20% or more bought the plan's
  way, a thin one by its breakout candle's close) against the plan: 14 trades, 64%, +$530 against 15 trades, 60%,
  +$438; first four fills a day +$588 against +$457; 04:00–07:00 New York +$374 on 7 against +$299 on 8; by day ahead
  on 12-04 (+$111 against 0), behind on 12-03 (+$179 against +$199), level on the other three. But with the POPs at 20%
  or more also bought at their own close in place of the stop over their high: 25 trades, 32%, **−$233** (those POPs
  alone: 20 trades, 20%, −$580). A POP candle's close is the top of the push more often than not, whatever its delta;
  the stop over its high is what leaves those out, and stays.
- **Collecting real ones.** The helper has `auto.popCandleMinutes` (3 in the operator's file): a POP of another candle
  than the automation trades is written down (`auto_recorded`) and never bought, and a yellow one has its 5-second hour
  and its stock's minutes kept; the operator's "mVWAP-BB 1 min" alert has sent POPs again since 12-10 20:07 Tashkent.
  `--real` runs this study on those alerts (their own price and high). The 5-second candles serve for the prices; the
  delta has to be the pane's, so each POP needs a probe run (`--targets`, then `pane_delta_probe.pine`,
  `pane_delta_read.py`): 50 runs a day at most, and TradingView kept one-second data at least a week back on 12-10.

**The first pullback to the basis after the band starts to widen** (`band_walk_pullback_study.py <the helper's logs
folder> [--widen 1.5 --back 5 --ride 2 --tol 1 --tp 20 --sl 10 --min-price 0.5 --list]`; the operator, 12-15, with two
2-minute charts of CNEY 12-10, band 15 / 2 on an EMA, arrows on two pullbacks: "can we catch such pullbacks/bounces …?
So, only when bb starts widening and price moves up by bb upper row, and price pulls back to its basis"). What the
script had sent there: LINE at 19:48 Tashkent at 1.17 (its 5% fall, `pull_to part`, eight minutes before the low at the
basis near 1.02) and BRK at 20:10; LINE 23:15, the 1-minute BK 23:21 at 1.75 and BRK 23:35: every one of them gray
(weak by the volume tests: the stock had traded heavily all day), so none was announced or shown.

The rule on 2-minute candles built from the saved 1-minute ones (empty minutes dropped): a candle closes over the
upper line with the band at least 1.5 times as wide as 5 candles before, the push has 2 candles whose high reached the
upper line, and after its highest high the first candle whose low comes within 1% over the basis as the candle before
left it (a close 3% under the basis or 15 candles end it). Counted from the stock's first POP alert of the day on (the
candles are saved because the stock popped), 12-02 → 12-14, nine days, $300 a trade, the take-profit and the stop played
on the 1-minute candles (a candle that reaches both is the stop; in the candle a waiting buy fills, only the stop).

| +20% / −10% | pullbacks | bought at the basis (a waiting limit) | bought at the open after the first green close |
|---|---|---|---|
| the rule as said | 570 (63 a day) | 337 trades, 38% in profit, +0.0%, +$3 | 389, 34%, −0.7%, −$844 |
| no widening asked | 1,093 | 620, 41%, +0.7%, +$1,229 | 734, 37%, −0.2%, −$402 |
| one close over the line is enough | 790 | 474, 40%, +0.3%, +$391 | 506, 35%, −0.8%, −$1,234 |
| neither condition | 1,652 | 941, 43%, +1.1%, +$3,087 | 1,040, 38%, +0.0%, +$98 |

With +10% / −5% the rule at the basis is 337 trades, 41%, +0.8%, +$843 (after the green close −$561); from $1 up at
+20% / −10% it is 252 trades, −$336, and "neither condition" 671 trades, +$1,443. By day the rule at the basis: +69,
−159, +21, +73, +274, −498, +291, +44, −113. All before commissions, which on $300 are about 0.7% a round trip.

- **It can be caught.** The rule finds the first arrow (19:54, a buy at 0.9935, +20% in 12 minutes); the second
  (23:26, 1.685, +20% in 9 minutes) only without the widening test: the band there had not widened 1.5 times by the
  first close over its upper line, so that number is too strict for the operator's own example.
- **It is not an edge as a rule.** About break-even at the basis and a loss after the bounce's green candle, as the BK
  measured before it (sections 4h / 4i): where the buy sits matters more than the shape. On CNEY's own day the looser
  rule has the two arrows as its two winners and two stops beside them (20:40 at 1.325, 22:04 at 1.558).
- **The two conditions do not sort the pullbacks.** Asking for the widening band and for the ride along the upper line
  cut the count and the result with it: the plain "first pullback to the basis after a close over the upper line" is
  the best row in every table. Nine days, stocks that popped that day, a limit assumed filled at its price.

**From the band's lower line to its upper one** (`band_swing_study.py <the helper's logs folder> [--minutes 3 --len 15
--tol 0 --wait 6 --done 6 --list TICKER]`; the operator, 12-15, with a 3-minute chart of GNLN 12-12 Tashkent, band 15 / 2
on an EMA, and three spots, 00:21–00:30, 02:03–02:15 and 05:33–05:39: "how to catch such pattern …? So, basically,
price is jumping from bottom bb line to upper line (sometime it slows down a little bit on the basis, then moves to
upper line)"). On the saved candles the three are one sequence: a low at the lower line (00:15, 02:03, 05:18–05:24),
within two to five candles a close back over the basis (00:21 at 1.06, 02:06 at 1.12, 05:33 at 1.32), then a close over
the upper line (00:30, 02:15, 05:42). The first thing that can be acted on is the close over the basis, so that is the
trigger: bought at the next candle's open, $300, counted from the stock's first POP alert of the day on, 04:00 to 19:30
New York (the third example, 19:33 New York, is past that), 12-02 → 12-15, ten days.

| the trigger | a day | the jump finished ¹ | +20% / −10% | +10% / −5% | out at the upper line, stop under the low |
|---|---|---|---|---|---|
| after a low at the lower line, the first close over the basis | 93 | 19% (under the lower line first: 15%) | 932 trades, 42% in profit, +0.44%, +$1,244 | 37%, −0.22%, −$628 | 54%, −0.31% (room 3.1%, risk 4.9%) |
| …the band under 8% wide | 52 | 23% (19%) | 515, 46%, +1.39%, +$2,147 | 40%, +0.27%, +$423 | 55%, −0.12% |
| …the band 8% wide or more | 42 | 15% (9%) | 417, 38%, −0.72%, −$903 | 33%, −0.84% | 53%, −0.55% |
| …after the close (16:00–19:30 New York) | 17 | 19% (12%) | 168, 42%, +0.14% | 36%, −0.86% | 49%, −0.56% |
| every other close over the basis (no touch before it) | 522 | 16% (9%) | 5,218, 42%, +0.73%, +$11,360 | 37%, −0.06% | 36%, −0.36% |

¹ a close over the upper line within 6 candles, before a close under the lower one.

- **It can be caught**: the trigger is on the first two examples (a buy at 1.06, +10% in 22 minutes; a buy at 1.11,
  +20% in 12 minutes).
- **The jump is the minority.** After the trigger the price closes over the upper line within 18 minutes one time in
  five; the three spots on the chart are of that fifth.
- **It is not an edge as a rule**: about even before commissions (0.7% a round trip on $300) with the wide bracket, a
  loss with the tight one, and the band's own trade has less room (3.1% to the upper line) than risk (4.9% to the low).
- **The touch of the lower line adds nothing**: every other close over the basis did as well or better.
- **A narrow band is the one lead**: under 8% wide the same trigger is +1.39% a trade and the jump finishes more
  often; found in these ten days and not checked on others.
- **Built as script v64's JUMP** (`docs/vwap-setup.md` §25) at the operator's "yes, let's build it": an alert to look,
  weak when the band is over 8% wide; not an entry rule.
- **On 1-minute candles with the operator's chart settings** (`--minutes 1 --len 15 --tol 2 --wait 6`, the same ten
  days; 12-15, after their "shouldn't the wider band be considered better?"): 9,087 triggers, 909 a day; +20% / −10%
  +0.69% a trade. By the band's width at the trigger: 0–4% +0.85% (the jump finished 25%), 4–8% +0.81% (16%), 8–12%
  +0.41% (10%), 12–20% −0.70% (11%), over 20% −4.13% (10%). A wider band has more room to its upper line (median 4.7%
  against 1.8%) and as much more risk to the low (5.5% against 2.0%), and the jump finishes half as often: wider is
  worse, and the turn is near 12%, not 8%. All before commissions (about 0.7% on $300).


## Manual-trade audit, POP universe base rate, and front-side 20 EMA pullback calibration (2026-12-16)

Prompted by the operator after `LINE` (v61–v63) and `JUMP` (v64) still produced no edge on paper/manual trading: full audit of the helper's `click` fills (`12-09` → `12-15`), the 12-day POP stock universe (`12-01` → `12-15`), and a conservative calibration of a stripped-down **Option A** manual playbook ("First Pullback to Rising 20 EMA").

### 1. Base rate of the POP universe (first yellow POP per stock-day, `12-01` → `12-15`, `n = 705`)
- **+30 min after POP:** median `−2.5%`, **62% lower** (`n = 698`).
- **+60 min after POP:** median `−3.1%`, **66% lower** (`n = 689`).
- **End of day:** median `−4.5%`, **64% lower** (`n = 705`).
- Combined with the 12-10 SEC shelf study (80–90% active/effective shelves), generic long patterns on dying/post-spike names (`JUMP`, `TAP`, wide-EMA bounces) fight strong downward drift and sit at `~0%` before commissions.

### 2. Audit of 41 real manual (`click`) trades (`12-09` → `12-15`)
- **40 closed in helper logs + `XHG` (`+$96`, closed in TWS while laptop slept):** `11W / 30L` (`27%` WR), `~$−382` gross (`−$478.5` across the 40 log-closed trades; avg win `+7.6%`, avg loss `−7.9%` — `< 1:1` R:R).
- **37 trades matched to saved 1m candles:** median 15m MFE `+6.4%`, median 15m MAE `−9.7%`; `62%` reached `+5%`, `27%` reached `+10%`, only `3%` (`1/37`) reached `+20%` within 15 min. Even untouched `+20% / −10%` on those 37 entries averaged `−3.2%` (`22%` WR).
- **Three main leaks:**
  1. **Payoff mismatch:** bracket set to `+20% / −10%`, but natural manual holding time is 1–7 min (0 trades held to `+20%`, winners manually cut at `+3–12%` including `TRNR +8.7%` → `+61%`, `YSXT +3%` → `+20%`, `XPON #2–#4` all → `+20%`) while losers hit full stops.
  2. **4 broken / IBKR 404 held-stop losses** (`DRMA −17.4%`, `XTLB −16.5%`, `GNLN −20.3%`, `SPRC −18.0%`): **`−$214`** (~45% of logged losses).
  3. **Re-entries & sub-`$1` pennies:** 14 re-entries (`#2–#5` on same ticker) lost **`−$142`**; 18 sub-`$1` trades lost **`−$166`** (plus ~2% share commissions).

### 3. Option A calibration: Front-side 1st pullback limit AT rising EMA (`12-01` → `12-15`, `640` stock-days)
Rules tested: `1m` traded bars, `>= $1.00`, within 90 min of first yellow POP, pushed over upper BB 20, EMA visibly rising (`>= +0.8%` over prior 5 bars, prior close above EMA), PM + RTH only (`04:00–16:00 NY`, after-hours excluded after measuring `11%` WR / `−3.83%` avg), max 1 trade per ticker. **Conservative fill/stop model:** entry-bar low touching stop counts immediately as a full stop (`SL0`), and **`0.6%` round-trip fee** is subtracted from every trade.

| Entry & liquidity filter (`$300` / trade, net of `0.6%` fee) | Trades (10 active days) | WR | Avg net | `$300` net | Green days | 1st half / 2nd half |
|---|---:|---:|---:|---:|---:|---|
| Chase green bounce off EMA 30 (`+10% / −5%`, 0.5% fee) | 84 | 25% | −2.03% | −$512 | — | losing |
| Limit at EMA 30, all liquidity (`+10% / −5%`, 0.5% fee) | 125 | 31% | −1.05% | −$396 | — | losing |
| Limit at EMA 15, 5m `$vol >= $1M` (`+10% / −5%`, `SL0`) | 54 | 37% | 0.00% | $0 | 6/10 | `+0.11%` / `−0.07%` |
| Limit at EMA 20, 5m `$vol >= $500k` (`+10% / −5%`, `SL0`) | 76 | 34% | −0.33% | −$75 | 6/10 | `−1.06%` / `+0.27%` |
| **Limit at EMA 20, 5m `$vol >= $1M` (`+10% / −5%`, `SL0`)** | **51** | **45%** | **+1.33%** | **+$203** | **5/10** | **`+2.12%` / `+0.82%`** |
| **Limit at EMA 20, 5m `$vol >= $1M` (`+12% / −6%`, `SL0`)** | **51** | **47%** | **+2.07%** | **+$317** | **6/10** | **`+2.67%` / `+1.69%`** |
| Limit at EMA 20, 5m `$vol >= $1M` (`+15% / −5%`, `SL0`) | 51 | 35% | +1.46% | +$223 | 7/10 | `+2.99%` / `+0.47%` |
| Limit at EMA 20, 5m `$vol >= $1M` (`+12% / −4%`, `SL0`) | 51 | 37% | +1.42% | +$217 | 6/10 | `+2.60%` / `+0.66%` |
| Limit at EMA 25, 5m `$vol >= $1M` (`+10% / −5%`, `SL0`) | 49 | 39% | +0.41% | +$60 | 6/10 | `+0.17%` / `+0.56%` |
| Limit at VWAP, 5m `$vol >= $1M` (`+10% / −5%`, 0.5% fee) | 48 | 29% | −1.31% | −$189 | — | losing |

- **Key findings:** (1) `EMA 20` is the clear sweet spot between too-shallow `EMA 9` and too-deep `EMA 30`; (2) `5m dollar volume >= $1M` separates liquid leaders from thin penny chop; (3) limit entry AT the EMA beats chasing green bounces by `+$700+`; (4) after-hours (`16:00–20:00 NY`) loses badly (`11%` WR).
- **Limits:** `n = 51` over 10 active days — a clean lead across neighboring brackets and both halves, **not** yet a proven long-term edge. Adopted for a disciplined **20-trading-day Paper validation** (`port 7497`, `$300`, `+12% / −6%`, `maxOrdersPerDay: 6`, `WatchOnly` automation collecting data).

### 4. Future fallback paths (Options B & C, parked during the 20-day Option A paper test)
- **Option B — Liquid `$10–$200` Stocks-in-Play during RTH (`09:30–11:30` NY / `19:30–21:30` Tashkent):** earnings/news gappers with `> 1M` pre-market volume and `0.03–0.10%` spreads; eliminates micro-cap dilution gravity (`64%` EOD drift lower), `2–6%` spreads, `−30%` air-pockets, commission drag, and IBKR 404 held-exit bugs. Core setups: 5m Opening Range Breakout and first pullback to VWAP / 9 EMA with `2:1–3:1` R:R using the same Finviz + TradingView + TWS helper stack.
- **Option C — Systematic Automation on Liquid RTH / Multi-Day Swings:** live `auto_delta_entry` signals (`12-11` → `12-15`, `n = 7`: `3` fills `1 TP / 2 SL`, `2` unfilled/gapped limits `YSXT`/`YAAS`, `2` missing 1m files including `NWGL`) confirmed micro-cap execution friction eats `1–2%` edges alive. If pivoting back to automation, move to liquid `$15+` stocks/ETFs on RTH or daily/hourly swing horizons (cf. `docs/swing-screener-spec.md`) where backtests and live fills agree.


## 15m 2T (2-Consecutive EMA 7 Touch → 3rd Candle Projected EMA) — 16-Day Research (2026-12-21 → 2026-12-22)

> **⚠ These numbers do not hold up; see the next section** (the whole Momentum list, 42 days: PF 1.25, not 3.07). They were
> tuned and scored on the same 16 days, on stocks chosen by their alerts, with trades closed where a file ended. The
> "do NOT re-propose" list below rests on the same sample.

Prompted by the operator on 15m charts of `JUNS`, `OMSW`, `TKLF`, and `WFF`: when a trending runner makes **2 consecutive 15m candles** that dip into a rising `15m EMA 7` and close above it, rest a limit at candle #3's **Projected `15m EMA 7`** (`max(emaAtOpen, EMA[1] + capped upward slope)`). Tested across all **16 saved trading days** (`2026-11-30 → 2026-12-21`, `2,619–2,916` stock-days in `tools/tws-bridge/logs/candles/`), **strictly zero-lookahead 1m fills**, `−0.6%` round-trip fee, conservative SL-first same-minute ties, `$500`/trade, split H1 (`11-30..12-10`) vs H2 (`12-11..12-21`).

### 1. Core Progression (v68 → v71, all positive in both H1 and H2)

| Rule evolution (`16 days`, `15m EMA 7`, `−0.6%` fee, `$500`/trade) | Fills | WR | Avg net | PF | `$500` P&L | H1 / H2 avg | Green days |
|---|---:|---:|---:|---:|---:|---|---:|
| 1-touch only (`+20% / −8%`, `>=$1`) | 105 | 30.5% | −0.16% | 0.97 | negative | negative | — |
| v68 2-touch front-side (`$1M`, `slope >= 2%`, `offHOD <= 18%`, `+25% / −8%`, `Proj +1%`) | 63 | 44.4% | +2.67% | 1.73 | — | 44.4% WR both | — |
| v69 clean candle #1 (`c0 >= EMA 7`, `EMA 7 > EMA 20`, `c1.open >= EMA 7`, `+25% / −8%`) | 53 | 49.1% | +4.56% | 2.11 | +$1,561 | green / green | — |
| v70 (`07:00–16:00 NY`, `slope 2–5%`, **STATIC `Follow OFF`**, `Proj +0.5%`, `60m` GTD, `$1M`) | 61 | 52.5% | +6.04% | 2.69 | +$1,842 | +7.07% / +4.65% | — |
| v70 with **`>= $150K` / 30m** (`+25% / −8%`, `Proj +0.5%`, `Follow OFF`) | 120 | 53.3% | +5.43% | 2.66 | +$3,261 | +5.52% / +5.32% | 12/16 |
| v70 with **`>= $150K` / 30m** (`+25% / −6%` tight-stop alt) | 120 | 47.5% | +4.82% | 2.56 | +$2,890 | +4.53% / +5.18% | 12/16 |
| **v71 (`+ t2C1SlopeMin >= 1.0%`, `t2MinUsd = 0`, `+25% / −8%`, `Proj +0.5%`, `Follow OFF`)** | **134** | **56.7%** | **+5.89%** | **3.07** | **+$3,944** | **+7.71% / +4.17%** | **15/16** |

### 2. Tested and Rejected on `2T` (do NOT re-propose)
- **`15m EMA 20` (and `EMA 9`, `EMA 12`):** all went negative in H2 (`EMA 20` 2-touch `n = 18, PF 1.48, H2 −4.17%`; `EMA 20` 1-touch `n = 31, PF 0.91, −$72`). Stick strictly to **`15m EMA 7`**.
- **Blind early entry 2–3 min before candle #2 closes:** drops from `PF 1.53–2.66` to **`PF 0.84–0.89`** because late-candle breakdowns close below `EMA 7` and keep dumping. Early `rem 3m` alert is strictly a heads-up; automation MUST wait for candle #2 close and confirm `c2Close >= 15m EMA 7` (`c2_broke_ema`).
- **`Follow ↑ = ON` (auto-trailing limit upward) on `2T`:** loses to **STATIC (`Follow ↑ = OFF`)** at every offset (`+0.0%..+2.0%`); at `Proj +0.5%`, Follow ON fell from `PF 2.69 (+$1,842)` to `PF 1.98 (+$1,478)` because ~9 chased candle #4–#5 fills averaged `−6.4%`.
- **Switching to `1m EMA 7/20` confirmation trigger at candle #3 open (`Case 1`: enter if `1m EMA 7 > EMA 20` & rising; `Case 2`: wait for `1m EMA 7` cross above `20`):** `Case 1` lost money at `−4%`/`−5%` stops, and both cases underperformed static `15m Proj EMA 7 + 0.5%` across every stop width (`−4%..−8%`) because buying green `1m` momentum chases above the 15m dip low.
- **Early pre-market (`04:00–07:00 NY`):** went `0/6` on `$1M+` and `1/8` on `$250K+`. After-hours (`16:00–20:00 NY`) was break-even (`PF 1.06`). Trade **`07:00–16:00 NY`** (`17:00–02:00` Tashkent).
- **Parabolic candle #2 slope (`>= 5.0%` per 15m bar):** went `2/11` (`−4.42%` avg, `PF 0.29`). Capped via `t2SlopeMax = 5.0`.
- **Flat candle #1 chop into vertical spike (`slp1 < 0.5%`, live `KITT 23:15` & `MODD 01:30`):** `n = 34, PF 1.13, H2 −1.00%` (6/14 green days). Filtered via v71 `t2C1SlopeMin = 1.0`.
- **Ultra-thin liquidity (`$50K–$150K` / 30m):** flat/losing (`PF 1.18, H2 −0.35%`). Floor set to **`$150K` / 30m** (`t2MinUsd = 150`, `auto.t2.minUsd30K = 150`), while keeping **`minPrice = 0`** (sub-`$1` bucket delivered `PF 3.10`).
- **Tight `−4%` / `−5%` stops on 15m entries:** cut WR from `53.3%` to `36.7%` / `40.8%` and `$500` P&L from `+$3,261` to `+$2,093` / `+$2,211` (`PF 2.18–2.24`). Keep **`−8%` SL** (or `−6%` tight-stop alt).

### 3. Deployed & Shadowing
- Pine **v71** (`apps/web/src/tv/mvwap-bb-setup.pine` §14), dedicated `15m` / `@ 15m` static buttons on dashboard `2T` cards, and `tools/tws-bridge` **`auto.t2`** channel running in **`WatchOnly`** (`$500 × 6 = $3,000`, `07:00–16:00 NY`, `maxStopsPerDay: 3`, `Proj EMA 7 + 0.5%` static `60m` GTD, `+25% / −8%`, saving 1m + 5s TWS candles for live paper grading). Full reference: `docs/vwap-setup.md` §27.


## 15m 2T on the whole Momentum list, under the automation's own rules (2026-12-22)

The operator: "Check how 2T setup implemented, and check if we can improve its profitability (with our current
automation settings) or not?"

**The section above does not hold up.** Its 57% win and PF 3.07 come from the helper's saved candle files, on the 16
days the filters were chosen on. On every stock of the Momentum list, with the account's rules and 26 earlier days beside
them, the live settings win **31%, +1.5% a trade, PF 1.25** (170 trades, 42 days, +$1,290 at $500 a trade); the 90%
interval over days is −0.3% to +3.4%. On the 26 earlier days alone: +0.4% a trade, PF 1.06.

```bash
cd apps/api/scripts/research/ema-vwap
# data/list_rows_*.csv.gz: export-list-rows.sql, one file per stretch of days
python3 -I -B t2_full_list_study.py data/list_rows_*.csv.gz --fetch    # Yahoo's candles; again later, it adds the new days
python3 -I -B t2_full_list_study.py data/list_rows_*.csv.gz            # everything below, ~40 s
```

The signal is script v71 with the operator's settings, judged at candle #2's close as the helper judges it, for a stock
that is on the Momentum list when the heads-up comes. The account: one position a stock, 3 waiting buys, 6 fills and 3
stops a day, held to +25% / −8% however long it takes. Prices are Yahoo's 5-minute candles; dollars, the day's gain and
the VWAP come from our own list rows; 0.6% is taken off each trade. "List prices" below is a second path, our own prices
every ~20 s while the stock is on the list. "Unseen" is 10-22 → 11-27, "tuned" 11-30 → 12-21.

### What made the first numbers too high (read before measuring on the saved candles again)

1. **Tuned and scored on the same 16 days.** H1 / H2 split those days, but every filter had been picked on both halves.
2. **The files are a chosen sample.** One exists only for a stock with a POP / PULL alert that day: 714 of the 1,260 list
   stock-days that could have signalled. The automation trades the others too.
3. **Trades were closed where the file ended.** 72 of 164 in a replay of the documented rule. A file ends 3 hours after
   the stock's last alert, and the automation has no such exit.

The other known trap, buying before the stock's first alert, was checked and is not it: few such trades, and they lose.

### 1. The live settings

| Days | Trades | Win | Avg | PF | $500 a trade |
|---|---:|---:|---:|---:|---:|
| 10-22 → 11-10 | 57 | 21% | −1.87% | 0.73 | −$534 |
| 11-11 → 11-27 | 48 | 35% | +3.07% | 1.55 | +$737 |
| 11-30 → 12-09 (tuned) | 28 | 36% | +3.16% | 1.57 | +$443 |
| 12-10 → 12-21 (tuned) | 37 | 38% | +3.48% | 1.68 | +$644 |
| **All** | **170** | **31%** | **+1.52%** | **1.25** | **+$1,290** |
| All, list prices | 161 | 32% | +1.45% | 1.24 | +$1,166 |

Three stretches of four made about +3% a trade and one lost. 44 trades were held past the day (+3.9% on average, the
worst −13.4%, the longest 32 days); the running total fell by $706 at its deepest. A trade varies by 15%, so 40 trades
give the average to ±4%, and telling +1.5% from zero takes about 270.

### 2. The target: the one change worth following

Stop −8%, everything else as it is. The last column is the difference to +25% on the same signals, 90% interval.

| Target | Win | Yahoo: avg, PF, $ | List prices: avg, PF, $ | Held | Against +25%, Yahoo / list prices |
|---|---:|---|---|---:|---|
| +20% | 37% | +1.61%, 1.29, +$1,398 | +1.82%, 1.33, +$1,473 | 1 day | +0.1 (−0.7…+1.0) / 0.0 (−0.9…+1.0) |
| **+25% (live)** | 31% | +1.52%, 1.25, +$1,290 | +1.45%, 1.24, +$1,166 | 1 day | |
| +30% | 29% | +1.98%, 1.32, +$1,675 | +1.76%, 1.28, +$1,399 | 1.5 days | +0.8 (+0.2…+1.4) / +0.8 (+0.2…+1.5) |
| +40% | 25% | +1.87%, 1.28, +$1,584 | +2.36%, 1.35, +$1,863 | 2 days | +0.3 (−0.8…+1.5) / +0.8 (−0.4…+2.3) |
| +50% | 22% | +2.18%, 1.32, +$1,821 | +3.31%, 1.48, +$2,615 | 2 days | +0.8 (−0.8…+2.6) / +2.0 (+0.2…+4.0) |
| **+60%** | 20% | +2.70%, 1.39, +$2,253 | +3.91%, 1.56, +$3,068 | 2 days | +1.0 (−0.9…+3.0) / +2.2 (−0.2…+4.6) |
| +100% | 14% | +1.37%, 1.18, +$1,131 | +2.27%, 1.30, +$1,759 | 3 days | +0.5 (−2.5…+3.8) / +1.7 (−1.2…+5.1) |

- Everything from +30% to +60% is ahead of +25% on both paths, so it is not one lucky number. +60% is also ahead without
  its three best trades (+$1,310 against +$912, and +$2,091 against +$733), and when a candle has to open or close over
  the target instead of only touching it (+$1,589 against +$593, and +$2,733 against +$463).
- It fits what the POP exits showed (`pop_exit_study.py`, `pop_run_exit_study.py`): the money is in a few long runs, and
  a near target cuts them.
- **It is not proven.** Three of the four intervals for +60% against +25% (two paths, a target touched or closed over)
  include zero, it was found among about 40 variations, it wins one trade in five, and in the bad stretch (10-22 → 11-10)
  it lost more: −3.5% a trade against −1.9%.

### 3. The other settings

| Change | Yahoo: avg (unseen / tuned) | List prices: avg (unseen / tuned) |
|---|---|---|
| live | +1.52% (+0.39 / +3.34) | +1.45% (+0.92 / +2.36) |
| no buys from 14:00 New York | +1.99% (+0.99 / +3.65) | +2.33% (+1.95 / +2.98) |
| sold at 15:55 / at 19:55 | +1.41% / +1.02% | +1.64% / +1.12% |
| stop −5% / −6% / −10% / −12% | +0.85% / +1.36% / +1.17% / +1.11% | +0.60% / +1.59% / +0.98% / +1.17% |
| stop to the entry at +8% / +12% | +1.06% / +1.11% | +0.41% / +0.87% |
| trail 10% from +12%; no target, trail 12% / 15% | +0.73%; +0.19% / +1.27% | +1.22%; +0.76% / +0.89% |
| limit at the projected EMA −2 / −1 / 0 / +1 / +2% | +0.14 / +0.64 / +1.68 / +1.26 / +0.77% | +1.50 / +1.98 / +0.86 / +1.56 / +1.06% |
| waits 15 / 30 / 120 minutes | +1.55% / +0.87% / +1.01% | +2.53% / +1.81% / +0.46% |
| no 3-stop cut / 2-stop cut / one a stock / 10 fills | +1.37 / +1.38 / +1.62 / +1.62% | +1.39 / +1.77 / +1.65 / +1.78% |
| every stop fills 1.5% worse | +0.49% | +0.43% |

"No buys from 14:00" is ahead in all four columns, and so are 13:00 and 15:00. But it removes only 17 trades, and other
trend entries in the same stocks did better from 14:00 on (+0.9% unseen, +2.9% tuned) than before it (+0.0% / +0.4%), so
it may be chance. The 15-minute wait earns more a trade on the list prices only, on a quarter fewer trades.

### 4. The filters

What each filter refuses, bought all the same (a good filter refuses losers), and the account without it. The live rule's
own signals, without the caps: unseen +0.11% (127), tuned +3.39% (73); the account: +1.52% (170), +$1,290.

| 2Ts that fail only | Unseen | Tuned | The account without the filter (Yahoo / list prices) |
|---|---:|---:|---|
| (the live rule) | | | +$1,290 / +$1,166 |
| v69: clean candle #1 | −0.83% (59) | −0.13% (40) | +$724 / +$900 |
| v70: slope under 5% | −4.91% (17) | −6.06% (13) | +$852 / +$777 |
| v71: candle #1 slope from 1% | +0.88% (57) | +1.42% (52) | +$1,001 / +$1,218 |
| slope from 2% | −1.54% (329) | +0.44% (203) | +$660 / −$57 |
| $150K in the two candles | +0.28% (15) | −0.76% (25) | +$1,095 / +$1,159 |
| up 15% on the day | +3.78% (8) | −4.87% (13) | +$1,075 / +$667 |
| EMA 7 within 18% of the high | +1.42% (55) | −0.66% (59) | +$1,060 / +$852 |
| price over the VWAP (−2%) | −8.60% (4) | +5.69% (3) | +$1,326 / +$1,110 |

The script's filters are fine as they are: without any one of them the account ends level or worse. v70's slope cap is the
clearest (its refusals lose in both periods). v71's candle #1 filter refuses trades as good as the ones it keeps, but
taking them back adds a fifth more trades for the same money, so there is no reason to touch it.

**No new filter carries over:** 38 splits by hour, price, distance from the high, day's gain,
dollars, slopes, float, time on the list, EMA distance and grade have an effect in one period that says nothing about the
other (correlation −0.12, the same sign in 15 of 38). Do not tune filters on these days again.

### 5. Is it the pattern?

The same stocks, the same order and exits, at every 15m close with EMA 7 over EMA 20 (no caps):

| | Unseen | Tuned |
|---|---|---|
| any such close | −0.40%, PF 0.94 (6,347) | −0.45%, PF 0.93 (4,808) |
| the 2T's slopes and near the high, without the two touches | −0.36%, PF 0.94 (306) | +1.21%, PF 1.20 (238) |
| the 2T | +0.70%, PF 1.11 (165) | +3.54%, PF 1.67 (91) |

The two touches are worth about 1 to 2 points a trade in both periods. The pattern is real; it is small.

### Limits, and what comes next

- Not in it: the helper's 2% spread limit and its red-delta check. At the POP alerts it logged in regular hours only
  about a third of the quotes were within 2%, so On may trade far less than this. Nobody has measured it at a 2T.
- Yahoo against TWS: the same signals end the same way in 208 of 240. Signals only one of the two sees are the weaker
  ones, so a small difference in the data changes which trades there are.
- 12 of 83 signals since 12-08 were on list stocks without a single TradingView alert that day: probably not on the
  alert's watchlist.
- Next: with ~40 trades of Watch only (two weeks), run this again with the new days and grade +25% against +60%, and the
  14:00 cut, on days none of this has seen. +5.9% a trade would show by then; a small edge will not.

### 6. The 2T by hand (script v72, `--part byhand`)

The operator, on the gray marks under `OMSW` 17:45, `JUNS` 20:00 and `WFF` 19:00 of 12-18: "such clean moves should be caught,
at least by manual trading, but automation should work as-is". The class: a 2T that fails only among the slope cap, the
distance below the high and the VWAP. Every one of them, without the caps:

| | A day | +20% first, within 3 h of the close | −8% first |
|---|---:|---:|---:|
| green 2T | 8.6 (361) | 17% | 52% |
| by hand | 9.6 (402) | 26% | 68% |

| By hand, bought with (Yahoo / list prices) | +25 / −8 | +60 / −8 | +15 / −10 |
|---|---|---|---|
| the EMA limit, 60 minutes | +0.07% / −0.08% | +0.05% / +0.09% | +0.16% / +0.66% |
| at once | −0.68% / −0.54% | +0.41% / +1.44% | −1.14% / −0.33% |
| a limit halfway to the projected EMA, 10 minutes | +0.95% / +1.60% | +1.46% / +3.03% | −0.03% / −0.16% |
| the same, placed 2 minutes late | +2.38% / +0.47% | +3.42% / +2.41% | +1.53% / −0.67% |

An alert for the eyes, not a rule: about one in four runs, and the halfway limit made −1.2% / +0.8% a trade (+25 / −8) on the
unseen days. Also tried, on every day but 12-18: the stock's first two-touch of the day against the later ones (25% and 27%
reach +20% first, so the first is not the clean one). How the operator's own picks among them do is the open question; the
rows are stored (`tier_events`, stage `t2h`) and the helper keeps their candles.
