"""The POP on 2-minute candles against 1-minute ones: a replica on the helper's own TWS candles.

The operator, 2026-12-02: "can measure our POP rules as well, with 2min tf?" (after bk_tf_study.py did the BK).
There are no real 2-minute POP alerts (the TradingView alerts run on 1 minute), so the script's own POP
(pinesim.simulate_pop: the basis, the run, the volume test) is run on 1-minute candles and on 2-minute (and
3-minute) candles built from them, on the same stocks and days, and the helper's POP rule (tools/tws-bridge,
"Automation", with the operator's config.json) is applied to each:

  a yellow POP (not weak); its `ran` 12% or more (auto.minRanPct); its price $0.50 or more; its alert (the POP
  candle's close) inside the ranges 04:00-05:00, 07:00-09:30, 09:30-16:00 New York; one trade a stock a day
  (a buy that never filled frees the stock); five trades a range (by the time they filled).

  Not applied: the RVol 1m rule for names on the Momentum list (auto.minRvol1; which names were on the list
  is not in the candle files) and the band limit (off in the operator's file).

Every trade is played on the 1-minute candles from the POP candle's close, whatever the signal's timeframe,
so the comparison is the signal alone: a buy stop 7% over the POP's close (limit 1% over the trigger, good
for 5 minutes; a candle that opens past the limit does not fill), then the exit as set: a quarter of the
shares at +10%, the stop at -10% moved to the entry once the best gain is +10%, and the rest trailing 15%
under the highest price from +10%, 20% from +30% (auto.trailSteps), never lowered; 1% slippage on a stop.

Candles: the helper's TWS files, as in bk_tf_study.py (whose loader this uses). Only stocks the 1-minute
alert sent a POP on have a file, so a 2-minute POP on a stock the 1-minute alert never flagged is not seen.

Usage: python3 -I -B pop_tf_study.py <the helper's candles folder>
"""
import collections
import datetime
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
from bk_tf_study import load, aggregate, minute_of, TZ  # noqa: E402
from pinesim import simulate_pop  # noqa: E402

RANGES = ((240, 300), (420, 570), (570, 960))
RAN_MIN, MIN_PRICE, PER_RANGE, SLIP = 12.0, 0.5, 5, 1.0
OFF, GAP, VALID = 7.0, 1.0, 5                          # auto.entryStopPct, entryStopLimitPct, entryValidSec / 60
SL, TP, PORTION, LOCK = 10.0, 10.0, 0.25, 10.0         # stopPct, takeProfitPct, takeProfitPortion, stopToEntryAtPct
STEPS = ((10.0, 15.0), (30.0, 20.0))                   # trailSteps


def enter(one, k0, price):
    """The buy stop from 1-minute candle k0 on → (fill candle, fill price) or None."""
    level = price * (1 + OFF / 100)
    for k in range(k0, min(len(one), k0 + VALID)):
        if one[k]['h'] >= level:
            px = max(level, one[k]['o'])
            return (k, px) if px <= level * (1 + GAP / 100) else None
    return None


def play(one, j, E):
    """The exit as set from a buy at E inside 1-minute candle j → (pct, how, exit time, quarter sold)."""
    stop, hi, size, banked = E * (1 - SL / 100), E, 1.0, 0.0
    kind = lambda: 'stop' if stop < E * 0.9999 else ('stop at the entry' if stop <= E * 1.0001 else 'trailing stop')

    def moved(h):
        nonlocal stop, hi, size, banked
        if size == 1.0 and h >= E * (1 + TP / 100):
            banked, size = PORTION * TP, 1.0 - PORTION
        hi = max(hi, h)
        g = (hi / E - 1) * 100
        if g >= LOCK:
            stop = max(stop, E)
        trail = None
        for at, pct in STEPS:
            if g >= at - 1e-9:
                trail = pct
        if trail is not None:
            stop = max(stop, hi * (1 - trail / 100))

    # the fill candle: bought on the way up, so its high came after the fill; its low may have come before,
    # so only its close is asked against the stop (a candle that opened over the trigger is all after the fill)
    start = j
    if one[j]['o'] < E * 0.99999:
        moved(one[j]['h'])
        start = j + 1
        if one[j]['c'] <= stop:
            return banked + size * (stop * (1 - SLIP / 100) / E - 1) * 100, kind(), one[j]['t'], size < 1
    for k in range(start, len(one)):
        if one[k]['l'] <= stop:
            px = min(stop, one[k]['o'])
            return banked + size * (px * (1 - SLIP / 100) / E - 1) * 100, kind(), one[k]['t'], size < 1
        moved(one[k]['h'])
    return banked + size * (one[-1]['c'] / E - 1) * 100, 'open at the end', one[-1]['t'], size < 1


def study(data, minutes, p, any_pop=False, ran_min=RAN_MIN):
    """→ (yellow POPs, POPs the rule takes, buys that filled before the counts, the trades). any_pop: gray POPs too."""
    cand, n_pop, n_rule = [], 0, 0
    for (tk, day), rows in data.items():
        alerts = simulate_pop(aggregate(rows, minutes), p=p, back_at='touch', band=True, body=True)
        one = [r for r in rows if r['t'].date() == day]
        for a in alerts:
            if a['kind'] != 'pop' or (a['weak'] and not any_pop) or a['t'].date() != day:
                continue
            n_pop += 1
            sent = a['t'] + datetime.timedelta(minutes=minutes)          # the alert: the POP candle's close
            if a['ran_pct'] is None or a['ran_pct'] < ran_min - 1e-9 or a['close'] < MIN_PRICE:
                continue
            if not any(lo <= minute_of(sent) < hi for lo, hi in RANGES):
                continue
            n_rule += 1
            k0 = next((i for i, r in enumerate(one) if r['t'] >= sent), None)
            e = None if k0 is None else enter(one, k0, a['close'])
            if e is not None:
                cand.append(dict(tk=tk, day=day, pop=a, sent=sent, one=one, j=e[0], E=e[1]))
    cand.sort(key=lambda c: (c['one'][c['j']]['t'], c['sent']))
    taken, per_range, trades = set(), collections.Counter(), []
    for c in cand:
        rng = next((r for r in RANGES if r[0] <= minute_of(c['sent']) < r[1]))
        if (c['tk'], c['day']) in taken or per_range[(c['day'], rng)] >= PER_RANGE:
            continue
        taken.add((c['tk'], c['day']))
        per_range[(c['day'], rng)] += 1
        pct, how, out, quarter = play(c['one'], c['j'], c['E'])
        trades.append(dict(c, pct=pct, how=how, out=out, quarter=quarter))
    return n_pop, n_rule, cand, trades


def line(label, n_pop, n_rule, cand, trades):
    pct = sorted((t['pct'] for t in trades), reverse=True)
    if not pct:
        return f"  {label:<52}{n_pop:>6}{n_rule:>6}{len(cand):>7}{0:>7}"
    return (f"  {label:<52}{n_pop:>6}{n_rule:>6}{len(cand):>7}{len(pct):>7} {100 * sum(x > 0 for x in pct) / len(pct):>5.0f}% "
            f"{statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+7.2f}% {sum(4 * x for x in pct):>+7.0f}$ "
            f"{sum(4 * x for x in pct[2:]):>+8.0f}$ {sum(t['quarter'] for t in trades):>6}")


def main():
    data = load(sys.argv[1])
    days = sorted({d for _, d in data})
    print(f"{len(data)} stock-days on the helper's TWS candles, {days[0]} → {days[-1]}; the helper's POP rule (ran ≥ {RAN_MIN:g}%, "
          f"≥ ${MIN_PRICE}, the ranges, one a stock, {PER_RANGE} a range), the buy stop +{OFF:g}% for {VALID} min, the exit as set "
          f"(a quarter at +{TP:g}%, stop −{SL:g}% → entry at +{LOCK:g}%, trail 15% from +10%, 20% from +30%), "
          f"played on 1-minute candles; before commission")
    head = (f"  {'':<52}{'POPs':>6}{'rule':>6}{'filled':>7}{'trades':>7} {'win':>6} {'avg':>8} {'median':>8} {'$400':>8} "
            f"{'no best 2':>9} {'¼ sold':>6}")
    base = dict(len=15, up=10.0, tol=0.0, wait=20)
    runs = (("1m candles, basis 15, pop 10% (the alert's)", 1, base),
            ("2m candles, basis 15, pop 10%", 2, base),
            ("2m candles, basis 20, pop 10%", 2, dict(base, len=20)),
            ("2m candles, basis 20, pop 12%", 2, dict(base, len=20, up=12.0)),
            ("2m candles, basis 15, pop 12%", 2, dict(base, up=12.0)),
            ("3m candles, basis 15, pop 10%", 3, base),
            ("1m candles, basis 20, pop 10%", 1, dict(base, len=20)))
    results = {}
    for d in [None] + days:
        sub = data if d is None else {k: v for k, v in data.items() if k[1] == d}
        print(f"\n{'all days' if d is None else d}" + ("" if d is not None else f" ({len(data)} stock-days)"))
        print(head)
        for label, minutes, p in runs:
            r = study(sub, minutes, p)
            if d is None:
                results[label] = r
            print(line(label, *r))
    clk = lambda x: x.astimezone(TZ).strftime('%H:%M')
    for label in (runs[0][0], runs[1][0]):
        print(f"\n  {label}: the trades one by one; times in Asia/Tashkent")
        for t in results[label][3]:
            pop = t['pop']
            print(f"    {t['day']} {t['tk']:<6} POP {clk(pop['t'])} closed {pop['close']:.4g} at {clk(t['sent'])} (ran {pop['ran_pct']:.1f}%) | "
                  f"bought {t['E']:.4g} at {clk(t['one'][t['j']]['t'])} | {t['how']} at {clk(t['out'])}: {t['pct']:+.1f}%"
                  f"{' (¼ sold)' if t['quarter'] else ''}")


if __name__ == '__main__':
    main()
