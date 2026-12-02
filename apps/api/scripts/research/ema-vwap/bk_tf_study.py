"""The BK on 2-minute candles against 1-minute ones: a replica on the helper's own TWS candles.

The operator, 2026-12-02: "is it possible measure/study our BK rules with 2min timeframe?" There are no
real 2-minute POP or BACK alerts (the TradingView alerts run on 1 minute), so the script's own POP and
BACK (pinesim.simulate_pop: the basis, the run, the volume test, the band's width, the POP candle's
body, the BACK at the touch of the line) are run on 1-minute candles and on 2-minute (and 3-minute)
candles built from them, on the same stocks and days, and the helper's BK rule (tools/tws-bridge,
"The BK channel") is applied to each:

  a yellow POP (not weak); the touch within N candles of it; the touch's level under the POP's price;
  the POP's band no wider than 9.6% (3 candles before the POP candle); the POP candle green; the level
  $0.50 or more; the touch inside the ranges (04:00-05:00, 07:00-16:00 New York); one BK a stock a
  day, five a range.

Every trade is bought at the line (the level, or the 1-minute candle's open when it opened under it)
inside the touch candle, found on the 1-minute candles, and played out on the 1-minute candles under
the helper's exit: all the shares at +7%, the stop at -5% (1% slippage on a stop), whatever the
signal's timeframe, so the comparison is the signal alone.

Candles: the helper's TWS files (tools/tws-bridge/logs/candles/<NY date>/<TICKER>.json: one-minute
trades with volume, two trading days up to three hours after the stock's last POP). A stock-day is
studied from 04:00 New York; the day before warms the basis, the band and the MACD. A file's day
ends three hours after its last POP: a trade still open then is valued at its last candle.

Usage: python3 -I -B bk_tf_study.py <the helper's candles folder>
"""
import collections
import datetime
import glob
import json
import os
import statistics
import sys
import zoneinfo

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
from pinesim import simulate_pop  # noqa: E402

ET = zoneinfo.ZoneInfo('America/New_York')
TZ = zoneinfo.ZoneInfo('Asia/Tashkent')
RANGES = ((240, 300), (420, 570), (570, 960))
BAND_MAX, MIN_PRICE, PER_RANGE, SLIP = 9.6, 0.5, 5, 1.0


def load(folder):
    """(ticker, NY day) → the 1-minute candles of that day and the trading day before, as dicts in NY time."""
    best = {}
    for f in sorted(glob.glob(os.path.join(folder, '*', '*.json'))):
        d = json.load(open(f))
        if not d.get('candles') or d.get('span') is None:
            continue
        rows = [dict(t=datetime.datetime.fromtimestamp(c[0], ET), o=c[1], h=c[2], l=c[3], c=c[4], v=float(c[5])) for c in d['candles']]
        days = sorted({r['t'].date() for r in rows})
        for day in days:
            n = sum(1 for r in rows if r['t'].date() == day)
            key = (d['ticker'], day)
            if key not in best or n > best[key][0]:
                best[key] = (n, rows)
    return {k: v[1] for k, v in best.items()}


def aggregate(rows, minutes):
    """1-minute candles → `minutes`-minute ones, aligned to the clock (TradingView's bars start on multiples)."""
    if minutes == 1:
        return [dict(r) for r in rows]
    out = []
    for r in rows:
        m = r['t'].hour * 60 + r['t'].minute
        start = r['t'].replace(hour=m // minutes * minutes // 60, minute=m // minutes * minutes % 60)
        if out and out[-1]['t'] == start:
            b = out[-1]
            b['h'], b['l'], b['c'], b['v'] = max(b['h'], r['h']), min(b['l'], r['l']), r['c'], b['v'] + r['v']
        else:
            out.append(dict(t=start, o=r['o'], h=r['h'], l=r['l'], c=r['c'], v=r['v']))
    return out


minute_of = lambda t: t.hour * 60 + t.minute
in_ranges = lambda t: any(lo <= minute_of(t) < hi for lo, hi in RANGES)


def bracket(one, k, E, tp=7.0, sl=5.0):
    """A plain bracket from a buy at E inside 1-minute candle k → (pct, how, exit time)."""
    target, stop = E * (1 + tp / 100), E * (1 - sl / 100)
    if one[k]['l'] <= stop:
        return (stop * (1 - SLIP / 100) / E - 1) * 100, 'stop', one[k]['t']
    if one[k]['c'] >= target:
        return tp, 'take-profit', one[k]['t']
    for m in range(k + 1, len(one)):
        o, h, low = one[m]['o'], one[m]['h'], one[m]['l']
        if low <= stop:
            return (min(stop, o) * (1 - SLIP / 100) / E - 1) * 100, 'stop', one[m]['t']
        if h >= target:
            return (max(target, o) / E - 1) * 100, 'take-profit', one[m]['t']
    return (one[-1]['c'] / E - 1) * 100, 'open at the end', one[-1]['t']


def study(data, minutes, p, max_candles):
    """→ (yellow POPs, BACKs after them, the BK candidates, the trades)."""
    cand, n_pop, n_back = [], 0, 0
    for (tk, day), rows in data.items():
        bars = aggregate(rows, minutes)
        alerts = simulate_pop(bars, p=p, back_at='touch', band=True, body=True)
        pops = {}
        for a in alerts:
            if a['t'].date() != day:
                if a['kind'] == 'pop':
                    pops = {}
                continue
            if a['kind'] == 'pop':
                if not a['weak']:
                    n_pop += 1
                pops = dict(a)
                continue
            if a['weak'] or not pops or pops.get('weak'):
                continue
            n_back += 1
            pop, level = pops, a['touched']
            if a['since'] > max_candles or not level < pop['close']:
                continue
            if pop.get('bb_w') is None or pop['bb_w'] > BAND_MAX + 1e-9:
                continue
            if pop.get('body_pct') is None or not pop['body_pct'] > 0:
                continue
            if level < MIN_PRICE or not in_ranges(a['t']):
                continue
            # the touch on the 1-minute candles inside that bar
            one = [r for r in rows if r['t'].date() == day]
            end = a['t'] + datetime.timedelta(minutes=minutes)
            k = next((i for i, r in enumerate(one) if a['t'] <= r['t'] < end and r['l'] <= level), None)
            if k is None:
                continue
            cand.append(dict(tk=tk, day=day, pop=pop, back=a, level=level, one=one, k=k, E=min(one[k]['o'], level)))
    cand.sort(key=lambda c: c['one'][c['k']]['t'])
    taken, per_range, trades = set(), collections.Counter(), []
    for c in cand:
        t = c['one'][c['k']]['t']
        rng = next(r for r in RANGES if r[0] <= minute_of(t) < r[1])
        if (c['tk'], c['day']) in taken or per_range[(c['day'], rng)] >= PER_RANGE:
            continue
        taken.add((c['tk'], c['day']))
        per_range[(c['day'], rng)] += 1
        pct, how, out = bracket(c['one'], c['k'], c['E'])
        trades.append(dict(c, pct=pct, how=how, out=out))
    return n_pop, n_back, cand, trades


def line(label, n_pop, n_back, cand, trades):
    pct = sorted((t['pct'] for t in trades), reverse=True)
    if not pct:
        return f"  {label:<58}{n_pop:>6}{n_back:>7}{len(cand):>6}{0:>7}"
    return (f"  {label:<58}{n_pop:>6}{n_back:>7}{len(cand):>6}{len(pct):>7} {100 * sum(x > 0 for x in pct) / len(pct):>6.0f}% "
            f"{statistics.fmean(pct):>+7.2f}% {sum(4 * x for x in pct):>+8.0f}$ {sum(4 * x for x in pct[2:]):>+8.0f}$")


def main():
    data = load(sys.argv[1])
    days = sorted({d for _, d in data})
    print(f"{len(data)} stock-days on the helper's TWS candles, {days[0]} → {days[-1]}; the helper's BK rule, bought at the line, "
          f"all at +7%, stop −5%, played out on 1-minute candles; before commission")
    head = f"  {'':<58}{'POPs':>6}{'BACKs':>7}{'BKs':>6}{'trades':>7} {'profit':>7} {'avg':>8} {'sum $400':>9} {'no best 2':>9}"
    base = dict(len=15, up=10.0, tol=0.0, wait=20)
    runs = (("1m candles, basis 15, pop 10% (the alert's), within 10 candles", 1, base, 10),
            ("2m candles, basis 15, pop 10%, within 10 candles (20 min)", 2, base, 10),
            ("2m candles, basis 15, pop 10%, within 5 candles (10 min)", 2, base, 5),
            ("2m candles, basis 20, pop 12% (the chart's), within 10 candles", 2, dict(base, len=20, up=12.0), 10),
            ("2m candles, basis 20, pop 12%, within 5 candles", 2, dict(base, len=20, up=12.0), 5),
            ("3m candles, basis 15, pop 10%, within 10 candles (30 min)", 3, base, 10),
            ("3m candles, basis 15, pop 10%, within 4 candles (12 min)", 3, base, 4),
            # 12-02: "if basis 20, pop 10%?"
            ("1m candles, basis 20, pop 10%, within 10 candles", 1, dict(base, len=20), 10),
            ("2m candles, basis 20, pop 10%, within 10 candles", 2, dict(base, len=20), 10),
            ("2m candles, basis 20, pop 10%, within 5 candles", 2, dict(base, len=20), 5))
    results = {}
    for d in [None] + days:
        sub = data if d is None else {k: v for k, v in data.items() if k[1] == d}
        print(f"\n{'all days' if d is None else d}" + ("" if d is not None else f" ({len(data)} stock-days)"))
        print(head)
        for label, minutes, p, maxc in runs:
            r = study(sub, minutes, p, maxc)
            if d is None:
                results[label] = r
            print(line(label, *r))
    for label in (runs[0][0], runs[1][0], runs[3][0]):
        print(f"\n  {label}: the trades one by one; times in Asia/Tashkent")
        for t in results[label][3]:
            pop, a = t['pop'], t['back']
            clk = lambda x: x.astimezone(TZ).strftime('%H:%M')
            print(f"    {t['day']} {t['tk']:<6} POP {clk(pop['t'])} at {pop['close']:.4g} (band {pop['bb_w']:.1f}%, body {pop['body_pct']:+.1f}%) | "
                  f"BK {clk(t['one'][t['k']]['t'])} at the line {t['level']:.4g}, bought {t['E']:.4g}, {a['since']} candles after | "
                  f"{t['how']} at {clk(t['out'])}: {t['pct']:+.1f}%")


if __name__ == '__main__':
    main()
