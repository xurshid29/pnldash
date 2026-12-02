"""The POP bought on a break of its own candle's high, by the pop's size: a replica on the helper's TWS candles.

The operator, 2026-12-03: "initially, POPs were designed to catch sudden, fast moves, And, after changing it to 3min tf,
I think it's almost impossible catch such moves. And, that's why buying above the POP candle high seems like a good
opportunity to catch the stock who has an intention to move higher ... I think we need to measure it thoroughly (also,
lower the 10% from basis rule maybe if needed)" — with AKAN, EZGO 12-02 and OMH 12-01 on the 3m chart.

The script's POP (pinesim.simulate_pop) on the helper's TWS candles, 3m (and 1m) built from TWS's one-minute ones, the
pop's size (the script's "a candle's high at least this % above the basis") at 10% (as set), 8, 7 and 5; the helper's
rule (yellow, $0.50 and over, the ranges, one trade a stock a day, five a range by the fills) with its own "ran at least
12%" or without it. The buys, from the POP candle's close, played on one-minute candles; a buy never waits past its range:

  as set           a buy stop 7% over the close, limit 1% over it, 5 minutes;
  over the high    a buy stop x% over the POP candle's high (x = 0, 0.5, 1, 2), limit 1% over it, W minutes (5, 15, 30);
  …, at least +7%  the same with the stop at least 7% over the close (5 minutes);
  close over high  the first candle of the POP's timeframe, within N, that closes over the POP's high: bought at the next
                   one-minute candle's open.

The exit as set (a quarter at +10%, the stop at −10% to the entry at +10%, the rest trailing 15% from +10% and 20% from
+30%). $400 a trade; net = after research/ema-vwap/floor_study.py's commission estimate (IBKR Pro Fixed assumed).

Usage: python3 -I -B pop_break_study.py <the helper's candles folder> [--minutes 3]
"""
import argparse
import collections
import datetime
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import floor_study as fs  # noqa: E402
import pop_tf_study as pt  # noqa: E402
from bk_tf_study import load, aggregate, minute_of  # noqa: E402
from pinesim import simulate_pop  # noqa: E402


def pops(data, minutes, up, ran_min):
    """The POPs the helper's rule takes, with their candle and the candles after it."""
    out = []
    for (tk, day), rows in data.items():
        bars = aggregate(rows, minutes)
        index = {b['t']: i for i, b in enumerate(bars)}
        one = [r for r in rows if r['t'].date() == day]
        for a in simulate_pop(bars, p=dict(len=15, up=up, tol=0.0, wait=20), back_at='touch', band=True, body=True):
            if a['kind'] != 'pop' or a['weak'] or a['t'].date() != day:
                continue
            sent = a['t'] + datetime.timedelta(minutes=minutes)
            if a['ran_pct'] is None or a['ran_pct'] < ran_min - 1e-9 or a['close'] < pt.MIN_PRICE:
                continue
            rng = next((r for r in pt.RANGES if r[0] <= minute_of(sent) < r[1]), None)
            k0 = next((k for k, r in enumerate(one) if r['t'] >= sent), None)
            if rng is None or k0 is None:
                continue
            i = index[a['t']]
            out.append(dict(tk=tk, day=day, sent=sent, rng=rng, one=one, k0=k0, close=a['close'], high=bars[i]['h'],
                            low=bars[i]['l'], after=bars[i + 1:], minutes=minutes))
    return out


def range_end(c):
    day = c['one'][0]['t']
    return day.replace(hour=c['rng'][1] // 60, minute=c['rng'][1] % 60, second=0, microsecond=0)


def stop_buy(c, level, wait_min):
    """A buy stop at `level`, limit 1% over it, from the POP's close for `wait_min` minutes (never past its range)."""
    until = min(c['sent'] + datetime.timedelta(minutes=wait_min), range_end(c))
    one = c['one']
    for k in range(c['k0'], len(one)):
        if one[k]['t'] >= until:
            return None
        if one[k]['h'] >= level:
            px = max(level, one[k]['o'])
            return (k, px) if px <= level * 1.01 else None
    return None


def close_over_high(c, n):
    """The first candle of the POP's timeframe, of the next n, that closes over the POP's high → the next 1m open."""
    one = c['one']
    for b in c['after'][:n]:
        if b['t'].date() != c['day']:
            break
        if b['c'] > c['high']:
            at = b['t'] + datetime.timedelta(minutes=c['minutes'])
            if at >= range_end(c):
                return None
            k = next((k for k, r in enumerate(one) if r['t'] >= at), None)
            return None if k is None else (k, one[k]['o'])
    return None


def trades(cands, buy):
    filled = []
    for c in cands:
        f = buy(c)
        if f is not None:
            filled.append(dict(c, j=f[0], E=f[1]))
    filled.sort(key=lambda c: (c['one'][c['j']]['t'], c['sent']))
    taken, per_range, out = set(), collections.Counter(), []
    for c in filled:
        key = (c['tk'], c['day'])
        if key in taken or per_range[(c['day'], c['rng'])] >= pt.PER_RANGE:
            continue
        taken.add(key)
        per_range[(c['day'], c['rng'])] += 1
        pct, how, _, quarter = pt.play(c['one'], c['j'], c['E'])
        out.append(dict(c, pct=pct, how=how, quarter=quarter))
    return out


ENTRIES = (
    ('as set: +7% over the close, 5 min', lambda c: stop_buy(c, c['close'] * 1.07, 5)),
    ('over the high, 5 min', lambda c: stop_buy(c, c['high'] * 1.0001, 5)),
    ('over the high +0.5%, 5 min', lambda c: stop_buy(c, c['high'] * 1.005, 5)),
    ('over the high +0.5%, 15 min', lambda c: stop_buy(c, c['high'] * 1.005, 15)),
    ('over the high +0.5%, 30 min', lambda c: stop_buy(c, c['high'] * 1.005, 30)),
    ('over the high +1%, 15 min', lambda c: stop_buy(c, c['high'] * 1.01, 15)),
    ('over the high +2%, 15 min', lambda c: stop_buy(c, c['high'] * 1.02, 15)),
    ('over the high +0.5%, at least +7%, 5 min', lambda c: stop_buy(c, max(c['close'] * 1.07, c['high'] * 1.005), 5)),
    ('a candle closes over the high, within 3', lambda c: close_over_high(c, 3)),
    ('a candle closes over the high, within 5', lambda c: close_over_high(c, 5)),
)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('candles')
    ap.add_argument('--minutes', type=int, default=3)
    args = ap.parse_args()
    data = load(args.candles)
    days = sorted({d for _, d in data})
    print(f"{len(data)} stock-days, {days[0]} → {days[-1]}; {args.minutes}m candles; the helper's POP rule and exit; $400 a trade")
    head = (f"  {'':<44}{'trades':>6} {'win':>5} {'avg':>7} {'gross':>7} {'no best 2':>9} {'net':>7} {'days +':>6}   "
            + ' / '.join(f'{d:%m-%d}' for d in days))

    def row(label, trs):
        if not trs:
            return f'  {label:<44}{0:>6}'
        p = sorted((t['pct'] for t in trs), reverse=True)
        per = [sum(4 * t['pct'] for t in trs if t['day'] == d) for d in days]
        return (f"  {label:<44}{len(p):>6} {100 * sum(x > 0 for x in p) / len(p):>4.0f}% {statistics.fmean(p):>+6.2f}% "
                f"{sum(4 * x for x in p):>+6.0f}$ {sum(4 * x for x in p[2:]):>+8.0f}$ {sum(4 * fs.net(t) for t in trs):>+6.0f}$ "
                f"{sum(x > 0 for x in per):>3}/{len(days)}   " + ' / '.join(f'{x:+.0f}' for x in per))

    for up in (10.0, 8.0, 7.0, 5.0):
        for ran_min, ran_label in ((max(up, 12.0), 'ran >= 12% (as set)'), (up, 'no ran rule')):
            if up >= 12 and ran_label != 'ran >= 12% (as set)':
                continue
            cands = pops(data, args.minutes, up, ran_min)
            print(f"\npop {up:g}% over the basis, {ran_label}: {len(cands)} POPs the rule takes")
            print(head)
            for label, buy in ENTRIES:
                print(row(label, trades(cands, buy)))


if __name__ == '__main__':
    main()
