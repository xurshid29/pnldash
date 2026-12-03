"""The POP's first stop under a VWAP line instead of 10% under the buy: a replica on the helper's TWS candles.

The operator, 2026-12-03, after the first morning of the live plan on paper (PAVS bought 3.35, stopped at 2.90 three
minutes later): "if the lowest vwap-1% is under the entry point but above our default -10% stp, place that stp below
that vwap-1%, otherwise use the default one (or maybe, vwap-2%)".

The POPs and the buy as the helper runs them now (pop_break_exit_study.py: 3-minute candles, pop 10%, the 12% rule,
yellow, $0.50 and over, one range 04:00-16:00 New York, a buy stop 1% over the POP candle's high, limit 1% over it, 15
minutes; one trade a stock a day). At the buy, the three VWAP lines (session, month, year) as bk_vwap_study.py builds
them: TWS's one-minute candles from 04:00, the month's and the year's earlier days fitted to TradingView's own values in
the real POP and BACK alerts (--real), else from candles. The first stop:

  as set        10% under the buy;
  lowest - X%   the lowest of the three lines less X% (X = 1, 2), when that is under the buy and over the 10% stop;
                else 10% under the buy;
  nearest - X%  the same with the highest line under the buy (the one the price would meet first).

Everything after the first stop is the POPs' exit as set: a quarter at +10%, the stop to the buy once the best gain is
+10%, the rest trailing 15% from +10% and 10% from +40%; 1% slippage on a stop. $300 a trade; net = after
research/ema-vwap/floor_study.py's commission estimate. Two sets of trades: every fill (no daily count), and the live plan
(5 a day by the fills).

Usage: python3 -I -B pop_vwap_stop_study.py <the helper's candles folder> --real <vwaps.csv>
"""
import argparse
import collections
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import bk_vwap_study as bv  # noqa: E402
import live_start_study as ls  # noqa: E402
import pop_break_exit_study as px  # noqa: E402
import pop_break_study as pb  # noqa: E402
import pop_tf_study as pt  # noqa: E402
from bk_tf_study import load, TZ  # noqa: E402

SLIP = 1.0
STEPS = ls.POP_STEPS
AMOUNT = 300


def play(one, j, E, first_stop):
    """pop_break_exit_study.play with the first stop at `first_stop` → (pct, how)."""
    stop, hi, left, banked, sold = first_stop, E, 1.0, 0.0, False
    kind = lambda: 'stop' if stop < E * 0.9999 else ('stop at the entry' if stop <= E * 1.0001 else 'trailing stop')

    def moved(h):
        nonlocal stop, hi, left, banked, sold
        if not sold and h >= E * 1.1:
            sold, banked, left = True, 0.25 * 10, 0.75
        hi = max(hi, h)
        gain = (hi / E - 1) * 100
        if gain >= 10:
            stop = max(stop, E)
        trail = None
        for at, pct in STEPS:
            if gain >= at - 1e-9:
                trail = pct
        if trail is not None:
            stop = max(stop, hi * (1 - trail / 100))

    start = j
    if one[j]['o'] < E * 0.99999:
        moved(one[j]['h'])
        start = j + 1
        if one[j]['c'] <= stop:
            return banked + left * (stop * (1 - SLIP / 100) / E - 1) * 100, kind(), sold
    for k in range(start, len(one)):
        if one[k]['l'] <= stop:
            px_ = min(stop, one[k]['o'])
            return banked + left * (px_ * (1 - SLIP / 100) / E - 1) * 100, kind(), sold
        moved(one[k]['h'])
    return banked + left * (one[-1]['c'] / E - 1) * 100, 'open at the end', sold


def first_stop(E, lines, pick, off):
    """→ (the first stop, whether a VWAP line set it)."""
    default = E * 0.9
    if pick is None:
        return default, False
    known = [v for v in lines if v is not None and v > 0]
    if not known:
        return default, False
    if pick == 'lowest':
        line = min(known)
    else:
        under = [v for v in known if v * (1 - off / 100) < E]
        if not under:
            return default, False
        line = max(under)
    level = line * (1 - off / 100)
    return (level, True) if default < level < E else (default, False)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('candles')
    ap.add_argument('--real', required=True)
    args = ap.parse_args()
    data = load(args.candles)
    days = sorted({d for _, d in data})
    points = bv.real_points(args.real)
    cache, dailies = {}, {}

    def lines_of(key):
        if key not in cache:
            tk, day = key
            if tk not in dailies:
                dailies[tk] = bv.daily(tk)
            lines_ = bv.Lines(tk, day, data[key], dailies[tk])
            if key in points:
                for name in ('month', 'year'):
                    lines_.use_fit(name, lines_.fit(name, points[key][name]))
            cache[key] = lines_
        return cache[key]

    pt.RANGES = ls.ONE
    cands = px.pops(data)
    filled = []
    for c in cands:
        f = pb.stop_buy(c, c['high'] * 1.01, 15)
        if f is not None:
            filled.append(dict(c, j=f[0], E=f[1]))
    filled.sort(key=lambda c: (c['one'][c['j']]['t'], c['sent']))

    def chosen(per_day):
        taken, count, out = set(), collections.Counter(), []
        for c in filled:
            key = (c['tk'], c['day'])
            if key in taken or (per_day is not None and count[c['day']] >= per_day):
                continue
            taken.add(key)
            count[c['day']] += 1
            out.append(c)
        return out

    for c in filled:
        c['lines'] = lines_of((c['tk'], c['day'])).at(c['one'][c['j']]['t'])

    rules = (('as set: 10% under the buy', None, 0), ('lowest line - 1%', 'lowest', 1), ('lowest line - 2%', 'lowest', 2),
             ('nearest line under the buy - 1%', 'nearest', 1), ('nearest line under the buy - 2%', 'nearest', 2))
    print(f"{len(data)} stock-days, {days[0]} → {days[-1]}; the POPs as built (bought 1% over the POP candle's high); ${AMOUNT} a trade; "
          f"lines fitted to TradingView's: month on {sum(lines_of(k).fitted['month'] for k in {(c['tk'], c['day']) for c in filled})}, "
          f"year on {sum(lines_of(k).fitted['year'] for k in {(c['tk'], c['day']) for c in filled})} of {len({(c['tk'], c['day']) for c in filled})} stock-days traded")
    head = (f"  {'':<40}{'trades':>6} {'VWAP stop':>9} {'win':>5} {'avg':>7} {'gross':>7} {'net':>7} {'no best 2':>9} {'stopped':>7} {'avg stop':>8} {'days +':>6}   "
            + ' / '.join(f'{d:%m-%d}' for d in days))

    def run(trs, pick, off):
        out = []
        for c in trs:
            s, used = first_stop(c['E'], c['lines'], pick, off)
            pct, how, quarter = play(c['one'], c['j'], c['E'], s)
            out.append(dict(c, pct=pct, how=how, quarter=quarter, used=used, stop_pct=(s / c['E'] - 1) * 100))
        return out

    def row(label, trs):
        k = AMOUNT / 100
        gross = [k * t['pct'] for t in trs]
        net = [k * t['pct'] - ls.fees(t, AMOUNT, ls.fixed) for t in trs]
        per = [sum(n for n, t in zip(net, trs) if t['day'] == d) for d in days]
        stopped = [t for t in trs if t['how'] == 'stop']
        return (f"  {label:<40}{len(trs):>6} {sum(t['used'] for t in trs):>9} {100 * sum(n > 0 for n in net) / len(trs):>4.0f}% "
                f"{statistics.fmean(t['pct'] for t in trs):>+6.2f}% {sum(gross):>+6.0f}$ {sum(net):>+6.0f}$ {sum(sorted(net, reverse=True)[2:]):>+8.0f}$ "
                f"{len(stopped):>7} {statistics.fmean(t['pct'] for t in stopped) if stopped else 0:>+7.1f}% {sum(x > 0 for x in per):>3}/{len(days)}   "
                + ' / '.join(f'{x:+.0f}' for x in per))

    for label, per_day in (('every fill, one trade a stock a day (no daily count)', None), ('the live plan: 5 a day by the fills', 5)):
        trs = chosen(per_day)
        print(f'\n{label}')
        print(head)
        for name, pick, off in rules:
            print(row(name, run(trs, pick, off)))

    trs = chosen(None)
    base = run(trs, None, 0)
    for name, pick, off in rules[1:]:
        alt = run(trs, pick, off)
        moved = [(b, a) for b, a in zip(base, alt) if a['used']]
        if not moved:
            continue
        k = AMOUNT / 100
        print(f"\n  {name}: the {len(moved)} trades whose stop a line set (every fill): as set {sum(k * b['pct'] for b, _ in moved):+.0f}$ → "
              f"{sum(k * a['pct'] for _, a in moved):+.0f}$ gross; stopped {sum(b['how'] == 'stop' for b, _ in moved)} → {sum(a['how'] == 'stop' for _, a in moved)}; "
              f"the stop {statistics.fmean(a['stop_pct'] for _, a in moved):+.1f}% from the buy on average")

    # where the lines stood at the buy
    lows = [(min(v for v in c['lines'] if v) / c['E'] - 1) * 100 for c in trs if any(c['lines'])]
    print(f"\n  the lowest line against the buy (every fill, {len(lows)} with a line): " + ', '.join(
        f"{lab} {sum(lo <= x < hi for x in lows)}" for lab, lo, hi in (('over the buy', 0, 1e9), ('0 to -5%', -5, 0), ('-5 to -9%', -9, -5),
                                                                       ('-9 to -10%', -10, -9), ('under -10%', -1e9, -10))))
    clk = lambda x: x.astimezone(TZ).strftime('%H:%M')
    print("\n  every fill: the buy, the lines (session / month / year), the first stop by 'lowest - 1%', and both results; times Asia/Tashkent")
    alt = run(trs, 'lowest', 1)
    f = lambda v: '   —  ' if v is None else f'{v:.4g}'
    for b, a in zip(base, alt):
        s, m, y = b['lines']
        print(f"    {b['day']:%m-%d} {b['tk']:<5} bought {b['E']:.4g} at {clk(b['one'][b['j']]['t'])} | s {f(s)} m {f(m)} y {f(y)} | "
              f"stop {a['stop_pct']:+.1f}%{' (line)' if a['used'] else ''} | as set {b['how']} {b['pct']:+.1f}% → {a['how']} {a['pct']:+.1f}%")


if __name__ == '__main__':
    main()
