"""The POP's buy against its own candle's upper wick and the ATR: a replica on the helper's TWS candles.

The operator, 2026-12-03, with OMH, BNGO and LOBO 12-02 (each POP candle's high above the +7% buy): "These are the pop
loosers. We need to improve enter rules ... maybe apply some indicators, such as ATR maybe, or ignore if POP candle high
is above the candle where we're entering".

The POPs of pop_tf_study.py (the script's POP replayed on the helper's TWS candles, 1m or built into 3m; the helper's rule:
yellow, ran >= 12%, $0.50 and over, the ranges; one trade a stock a day, five a range), the buy from the POP candle's close,
good for 5 minutes, played on 1-minute candles under the exit as set. The buys compared:

  as set        a buy stop 7% over the close (limit 1% over it);
  skip wick     as set, but no buy when the POP candle's high is already at or over that +7%;
  break high    a buy stop at the POP candle's high + 0.5% (at least the +7%);
  1 / 2 ATR     a buy stop one or two ATRs over the close (ATR 14, Wilder's, of the POP's own candles).

Then the buys as set split by the POP candle's upper wick (its high over its close, %) and by the ATR (% of the close).

Usage: python3 -I -B pop_wick_study.py <the helper's candles folder>
"""
import collections
import datetime
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import pop_tf_study as pt  # noqa: E402
from bk_tf_study import load, aggregate, minute_of  # noqa: E402
from pinesim import simulate_pop  # noqa: E402

GAP = 1.0


def atr_series(bars, n=14):
    out, prev, atr = [], None, None
    for i, b in enumerate(bars):
        tr = b['h'] - b['l'] if prev is None else max(b['h'] - b['l'], abs(b['h'] - prev), abs(b['l'] - prev))
        atr = tr if atr is None and i == 0 else ((atr * (n - 1) + tr) / n if i >= 1 else tr)
        out.append(atr if i >= n else None)
        prev = b['c']
    return out


def buy_stop(one, k0, level):
    for k in range(k0, min(len(one), k0 + pt.VALID)):
        if one[k]['h'] >= level:
            px = max(level, one[k]['o'])
            return (k, px) if px <= level * (1 + GAP / 100) else None
    return None


def pops(data, minutes):
    base = dict(len=15, up=10.0, tol=0.0, wait=20)
    out = []
    for (tk, day), rows in data.items():
        bars = aggregate(rows, minutes)
        atr = atr_series(bars)
        index = {b['t']: i for i, b in enumerate(bars)}
        one = [r for r in rows if r['t'].date() == day]
        for a in simulate_pop(bars, p=base, back_at='touch', band=True, body=True):
            if a['kind'] != 'pop' or a['weak'] or a['t'].date() != day:
                continue
            sent = a['t'] + datetime.timedelta(minutes=minutes)
            if a['ran_pct'] is None or a['ran_pct'] < pt.RAN_MIN - 1e-9 or a['close'] < pt.MIN_PRICE:
                continue
            rng = next((r for r in pt.RANGES if r[0] <= minute_of(sent) < r[1]), None)
            if rng is None:
                continue
            i = index[a['t']]
            k0 = next((k for k, r in enumerate(one) if r['t'] >= sent), None)
            if k0 is None:
                continue
            c, h = a['close'], bars[i]['h']
            out.append(dict(tk=tk, day=day, sent=sent, rng=rng, one=one, k0=k0, close=c, high=h,
                            wick=(h / c - 1) * 100, atr=atr[i], atr_pct=None if atr[i] is None else atr[i] / c * 100))
    return sorted(out, key=lambda p: (p['sent'], p['tk']))


def trades(cands, level_of):
    """One trade a stock a day, five a range (by fill), from each POP's buy level (None = no buy)."""
    filled = []
    for c in cands:
        level = level_of(c)
        if level is None:
            continue
        f = buy_stop(c['one'], c['k0'], level)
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
        pct, how, _, _ = pt.play(c['one'], c['j'], c['E'])
        out.append(dict(c, pct=pct, how=how))
    return out


def main():
    data = load(sys.argv[1])
    days = sorted({d for _, d in data})

    def row(label, trs, n=None):
        if not trs:
            return f'  {label:<42}{"" if n is None else n:>5}{0:>7}'
        p = sorted((t['pct'] for t in trs), reverse=True)
        per = ' / '.join(f"{sum(4 * t['pct'] for t in trs if t['day'] == d):+.0f}" for d in days)
        return (f"  {label:<42}{'' if n is None else n:>5}{len(p):>7} {100 * sum(x > 0 for x in p) / len(p):>5.0f}% {statistics.fmean(p):>+7.2f}% "
                f"{sum(4 * x for x in p):>+7.0f}$ {sum(4 * x for x in p[2:]):>+8.0f}$   {per}")

    print(f"{len(data)} stock-days, {days[0]} → {days[-1]}; the helper's POP rule and exit; $400 a trade before commission")
    for minutes in (3, 1):
        cands = pops(data, minutes)
        print(f"\n{minutes}m candles: {len(cands)} POPs the rule takes")
        print(f"  {'':<42}{'POPs':>5}{'trades':>7} {'win':>6} {'avg':>8} {'$400':>8} {'no best 2':>9}   " + ' / '.join(f'{d:%m-%d}' for d in days))
        as_set = lambda c: c['close'] * 1.07
        for label, f in (("as set: +7% over the close", as_set),
                         ("skip when the POP's high >= the +7%", lambda c: None if c['high'] >= c['close'] * 1.07 else c['close'] * 1.07),
                         ("break the POP's high (+0.5%, >= +7%)", lambda c: max(c['close'] * 1.07, c['high'] * 1.005)),
                         ("1 ATR over the close", lambda c: None if c['atr'] is None else c['close'] + c['atr']),
                         ("2 ATR over the close", lambda c: None if c['atr'] is None else c['close'] + 2 * c['atr']),
                         ("skip wick, else +7% or 1 ATR, the higher", lambda c: None if c['high'] >= c['close'] * 1.07 or c['atr'] is None
                          else max(c['close'] * 1.07, c['close'] + c['atr']))):
            n = sum(1 for c in cands if f(c) is not None)
            print(row(label, trades(cands, f), n))
        base = trades(cands, as_set)
        print('  the buys as set, by the POP candle\'s upper wick (its high over its close)')
        for lo, hi in ((0, 2), (2, 5), (5, 7), (7, 12), (12, 999)):
            print(row(f'    wick {lo}–{hi if hi < 999 else "…"}%', [t for t in base if lo <= t['wick'] < hi]))
        print('  the buys as set, by the ATR (% of the close)')
        for lo, hi in ((0, 3), (3, 5), (5, 8), (8, 999)):
            print(row(f'    ATR {lo}–{hi if hi < 999 else "…"}%', [t for t in base if t['atr_pct'] is not None and lo <= t['atr_pct'] < hi]))


if __name__ == '__main__':
    main()
