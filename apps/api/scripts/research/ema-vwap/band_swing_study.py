#!/usr/bin/env python3
"""From the band's lower line to its upper one (2026-12-15).

The operator, with a 3-minute chart of GNLN 12-12 Tashkent (Bollinger band 15, 2, an EMA basis) and three spots on it
(00:21–00:30, 02:03–02:15, 05:33–05:39): "how to catch such pattern …? So, basically, price is jumping from bottom bb
line to upper line (sometime it slows down a little bit on the basis, then moves to upper line)".

On the saved candles the three are one sequence: a candle's low at the lower line, within a few candles a close back
over the basis, then a close over the upper line. The first thing that can be acted on is the close over the basis, so
that is the trigger measured here:

  the touch    a candle's low at or under the band's lower line (within --tol % over it)
  the trigger  the first candle, that one or one of the --wait after it, that closes over the basis after a close at
               or under it
  the buy      the open of the next candle
  the exits    a take-profit and a stop in % of the buy; and the pattern's own trade: out at the upper line as it
               stood at the trigger, stopped under the lowest low since the touch

Beside it, every other close that crosses over the basis (no touch of the lower line before it), and how often the
jump is finished: a close over the upper line within --done candles, before a close under the lower one.

Counted from the stock's first POP alert of the day on (its candles are saved because it popped), 04:00 to 19:30 New
York, the days from 12-02. The 1-minute candles play the exits (a candle that reaches both is the stop).

  python3 band_swing_study.py <tools/tws-bridge/logs> [--minutes 3 --tol 0 --wait 6 --list]
"""
import argparse
import collections
import datetime
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # run with -I: the folder is not on the path
import band_walk_pullback_study as bw  # noqa: E402

ET, TASHKENT = bw.ET, bw.TASHKENT


def resample(rows, sec):
    out = []
    for t, o, h, l, c, v in rows:
        k = t // sec * sec
        if out and out[-1][0] == k:
            x = out[-1]
            x[2], x[3], x[4], x[5] = max(x[2], h), min(x[3], l), c, x[5] + v
        else:
            out.append([k, o, h, l, c, v])
    return out


def play_abs(one, start_ts, buy, target, stop):
    last = None
    for t, o, h, l, c, v in one:
        if t < start_ts:
            continue
        last = (t, c)
        if l <= stop:
            return ((min(o, stop) / buy - 1) * 100, 'stop', (t - start_ts) / 60)
        if h >= target:
            return ((max(o, target) / buy - 1) * 100, 'target', (t - start_ts) / 60)
    return None if last is None else ((last[1] / buy - 1) * 100, 'end', (last[0] - start_ts) / 60)


def find(cs, basis, up, lo, a):
    """(index of the trigger candle, touched: bool, lowest low since the touch)."""
    out, touch_i, low = [], None, None
    for i in range(20, len(cs)):
        if lo[i] is None or basis[i - 1] is None:
            continue
        t, o, h, l, c, v = cs[i]
        if touch_i is not None and i - touch_i > a.wait:
            touch_i = None
        if l <= lo[i] * (1 + a.tol / 100):
            low = l if touch_i is None else min(low, l)
            touch_i = i if touch_i is None else touch_i
        elif touch_i is not None:
            low = min(low, l)
        if c > basis[i] and cs[i - 1][4] <= basis[i - 1]:
            out.append((i, touch_i is not None, low if touch_i is not None else l))
            touch_i = None
    return out


def done(cs, up, lo, i, n):
    """After the trigger at i: 'upper' when a close over the upper line comes within n candles before one under the lower."""
    for j in range(i + 1, min(i + 1 + n, len(cs))):
        if up[j] is None:
            continue
        if cs[j][4] > up[j]:
            return 'upper'
        if cs[j][4] < lo[j]:
            return 'lower'
    return 'neither'


def trades(data, first, a):
    out = []
    for (tk, day), rows in sorted(data.items()):
        if day < bw.FIRST_DAY or (tk, day) not in first:
            continue
        cs = resample(rows, a.minutes * 60)
        basis, up, lo = bw.band(cs, a.len)
        at = lambda hh, mm: datetime.datetime.combine(day, datetime.time(hh, mm), ET).timestamp()
        one = [r for r in rows if at(4, 0) <= r[0] < at(20, 0)]
        for i, touched, low in find(cs, basis, up, lo, a):
            if i + 1 >= len(cs):
                continue
            t = cs[i + 1][0]
            buy = cs[i + 1][1]
            if t < max(at(4, 0), first[(tk, day)]) or t >= at(19, 30) or buy < a.min_price:
                continue
            width = (up[i] - lo[i]) / basis[i] * 100
            row = dict(tk=tk, day=day, t=t, buy=buy, touched=touched, width=width, late=t >= at(16, 0), done=done(cs, up, lo, i, a.done),
                       a=bw.play(one, t, buy, 20, 10), b=bw.play(one, t, buy, 10, 5))
            if up[i] > buy and low < buy:
                row['band'] = play_abs(one, t, buy, up[i], low * 0.999)
                row['room'] = (up[i] / buy - 1) * 100
                row['risk'] = (1 - low * 0.999 / buy) * 100
            out.append(row)
    return out


def line(name, rows, key, usd):
    got = [r[key] for r in rows if r.get(key) is not None]
    if not got:
        return f'  {name:34s} no trades'
    pct = [g[0] for g in got]
    total = sum(p / 100 * usd for p in pct)
    how = collections.Counter(g[1] for g in got)
    return (f'  {name:34s} {len(pct):5d} trades  {sum(1 for p in pct if p > 0) / len(pct) * 100:3.0f}% in profit  avg {sum(pct) / len(pct):+5.2f}%  '
            f'sum {total:+7.0f}$   target {how["target"]} / stop {how["stop"]} / end {how["end"]}')


def table(title, rows, a, days):
    n = len(rows)
    fin = collections.Counter(r['done'] for r in rows)
    print(f'\n{title}: {n} triggers, {n / len(days):.0f} a day; the band\'s width at the trigger: median {sorted(r["width"] for r in rows)[n // 2]:.1f}%')
    print(f'  the jump finished (a close over the upper line within {a.done} candles, before one under the lower): {fin["upper"] / n * 100:.0f}%; fell under the lower line first: {fin["lower"] / n * 100:.0f}%; neither: {fin["neither"] / n * 100:.0f}%')
    print(line('+20% / −10%', rows, 'a', a.usd))
    print(line('+10% / −5%', rows, 'b', a.usd))
    band = [r for r in rows if 'band' in r]
    if band:
        print(line('out at the upper line, stop under the low', band, 'band', a.usd)
              + f'   (room to the line: median {sorted(r["room"] for r in band)[len(band) // 2]:.1f}%, risk {sorted(r["risk"] for r in band)[len(band) // 2]:.1f}%)')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs')
    ap.add_argument('--minutes', type=int, default=3)
    ap.add_argument('--len', type=int, default=15)
    ap.add_argument('--tol', type=float, default=0.0)
    ap.add_argument('--wait', type=int, default=6)
    ap.add_argument('--done', type=int, default=6)
    ap.add_argument('--usd', type=float, default=300.0)
    ap.add_argument('--min-price', type=float, default=0.5)
    ap.add_argument('--list', help='print the triggers of one ticker')
    a = ap.parse_args()
    data, first = bw.load(a.logs), bw.first_alerts(a.logs)
    days = sorted({d for (_, d) in data if d >= bw.FIRST_DAY})
    rows = trades(data, first, a)
    print(f'{len(days)} days ({days[0]} → {days[-1]}); {a.minutes}-minute candles, band {a.len} / 2 on an EMA; ${a.usd:.0f} a trade, bought at the open after the trigger')
    yes, no = [r for r in rows if r['touched']], [r for r in rows if not r['touched']]
    table('After a low at the lower line, the first close over the basis', yes, a, days)
    table('…of those, the band at least 8% wide', [r for r in yes if r['width'] >= 8], a, days)
    table('…of those, the band under 8% wide', [r for r in yes if r['width'] < 8], a, days)
    table('…in the regular session and before it (to 16:00 New York)', [r for r in yes if not r['late']], a, days)
    table('…after the close (16:00 to 19:30 New York)', [r for r in yes if r['late']], a, days)
    table('Every other close over the basis (no touch of the lower line before it)', no, a, days)
    print('\nBy day, after a low at the lower line, +20% / −10% and +10% / −5%:')
    for d in days:
        rs = [r for r in yes if r['day'] == d]
        print(f'  {d}  {len(rs):4d}   {sum(r["a"][0] / 100 * a.usd for r in rs if r["a"]):+6.0f}$   {sum(r["b"][0] / 100 * a.usd for r in rs if r["b"]):+6.0f}$')
    if a.list:
        print(f'\n{a.list}, every trigger (Tashkent time of the buy):')
        for r in rows:
            if r['tk'] == a.list:
                f = lambda x: 'none' if x is None else f'{x[0]:+.1f}% {x[1]} {x[2]:.0f}m'
                print(f'  {datetime.datetime.fromtimestamp(r["t"], TASHKENT):%m-%d %H:%M} {"after a touch" if r["touched"] else "no touch    "} buy {r["buy"]:.4g}  band {r["width"]:.1f}% wide, then {r["done"]:7s}  +20/−10 {f(r["a"])}   +10/−5 {f(r["b"])}   band trade {f(r.get("band"))}')


if __name__ == '__main__':
    main()
