"""The POP bought over its candle's high: its trail, its profit-taking, and the band's width. A replica on TWS candles.

The operator, 2026-12-03, after LICN (bought 1% over its POP candle's high, +39.5%, the rest sold 20% under its top while
the price went on): "How to fix this trail problem? Also, should we really apply bb width filter even after we changed
POPs entry rule?"

The POPs and the buy of pop_break_study.py as built (3-minute candles, pop 10%, the 12% rule, yellow, $0.50 and over, the
ranges, one trade a stock a day, five a range by the fills; a buy stop 1% over the POP candle's high, limit 1% over it,
15 minutes). The exits compared, all with the first stop at −10% moved to the entry once the best gain is +10% and 1%
slippage on a stop: the part sold at fixed gains (a quarter at +10% as set; more quarters at +30% / +50%), and the trail of
the rest (`steps`: the trail % from each best gain on). Then, under the exit as set, the trades by the POP's band (BB 20, 2
of the POP's own closes, its width three candles before the POP candle, as the script sends `bbw`), and the band's limit
as a rule asked before the counts.

Usage: python3 -I -B pop_break_exit_study.py <the helper's candles folder>
"""
import collections
import datetime
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import floor_study as fs  # noqa: E402
import pop_break_study as pb  # noqa: E402
import pop_tf_study as pt  # noqa: E402
from bk_tf_study import load, aggregate, minute_of  # noqa: E402
from pinesim import simulate_pop  # noqa: E402

SLIP = 1.0


def play(one, j, E, steps, ladder=((10.0, 0.25),)):
    """From a buy at E inside candle j (bought on the way up): `ladder` = [(gain %, part of the shares)] sold at those gains;
    the stop −10%, to the entry at +10%; the rest trailing by `steps` [(from best gain %, trail %)], never down.
    → (pct, how, sold at a ladder step)."""
    stop, hi, left, banked = E * 0.9, E, 1.0, 0.0
    done = [False] * len(ladder)
    kind = lambda: 'stop' if stop < E * 0.9999 else ('stop at the entry' if stop <= E * 1.0001 else 'trailing stop')

    def moved(h):
        nonlocal stop, hi, left, banked
        for i, (g, part) in enumerate(ladder):
            if not done[i] and h >= E * (1 + g / 100):
                done[i] = True
                banked += part * g
                left -= part
        hi = max(hi, h)
        gain = (hi / E - 1) * 100
        if gain >= 10:
            stop = max(stop, E)
        trail = None
        for at, pct in steps:
            if gain >= at - 1e-9:
                trail = pct
        if trail is not None:
            stop = max(stop, hi * (1 - trail / 100))

    start = j
    if one[j]['o'] < E * 0.99999:
        moved(one[j]['h'])
        start = j + 1
        if one[j]['c'] <= stop:
            return banked + left * (stop * (1 - SLIP / 100) / E - 1) * 100, kind(), any(done)
    for k in range(start, len(one)):
        if one[k]['l'] <= stop:
            px = min(stop, one[k]['o'])
            return banked + left * (px * (1 - SLIP / 100) / E - 1) * 100, kind(), any(done)
        moved(one[k]['h'])
    return banked + left * (one[-1]['c'] / E - 1) * 100, 'open at the end', any(done)


def pops(data):
    """pop_break_study.pops with the POP's band width."""
    out = []
    for (tk, day), rows in data.items():
        bars = aggregate(rows, 3)
        index = {b['t']: i for i, b in enumerate(bars)}
        one = [r for r in rows if r['t'].date() == day]
        for a in simulate_pop(bars, p=dict(len=15, up=10.0, tol=0.0, wait=20), back_at='touch', band=True, body=True):
            if a['kind'] != 'pop' or a['weak'] or a['t'].date() != day:
                continue
            sent = a['t'] + datetime.timedelta(minutes=3)
            if a['ran_pct'] is None or a['ran_pct'] < 12 - 1e-9 or a['close'] < pt.MIN_PRICE:
                continue
            rng = next((r for r in pt.RANGES if r[0] <= minute_of(sent) < r[1]), None)
            k0 = next((k for k, r in enumerate(one) if r['t'] >= sent), None)
            if rng is None or k0 is None:
                continue
            i = index[a['t']]
            out.append(dict(tk=tk, day=day, sent=sent, rng=rng, one=one, k0=k0, close=a['close'], high=bars[i]['h'],
                            bb_w=a.get('bb_w'), minutes=3))
    return out


def trades(cands, steps, ladder=((10.0, 0.25),), want=lambda c: True):
    filled = []
    for c in cands:
        if not want(c):
            continue
        f = pb.stop_buy(c, c['high'] * 1.01, 15)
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
        pct, how, quarter = play(c['one'], c['j'], c['E'], steps, ladder)
        out.append(dict(c, pct=pct, how=how, quarter=quarter))
    return out


def main():
    data = load(sys.argv[1])
    days = sorted({d for _, d in data})
    cands = pops(data)
    print(f"{len(data)} stock-days, {days[0]} → {days[-1]}; 3m POPs ({len(cands)} the rule takes), bought 1% over the POP candle's high "
          f"within 15 minutes; $400 a trade")
    head = (f"  {'':<60}{'trades':>6} {'win':>5} {'avg':>7} {'gross':>7} {'no best 2':>9} {'net':>7} {'days +':>6}   "
            + ' / '.join(f'{d:%m-%d}' for d in days))

    def row(label, trs):
        if not trs:
            return f'  {label:<60}{0:>6}'
        p = sorted((t['pct'] for t in trs), reverse=True)
        per = [sum(4 * t['pct'] for t in trs if t['day'] == d) for d in days]
        return (f"  {label:<60}{len(p):>6} {100 * sum(x > 0 for x in p) / len(p):>4.0f}% {statistics.fmean(p):>+6.2f}% "
                f"{sum(4 * x for x in p):>+6.0f}$ {sum(4 * x for x in p[2:]):>+8.0f}$ {sum(4 * fs.net(t) for t in trs):>+6.0f}$ "
                f"{sum(x > 0 for x in per):>3}/{len(days)}   " + ' / '.join(f'{x:+.0f}' for x in per))

    Q = ((10.0, 0.25),)
    exits = (
        ('as set: 1/4 at +10%; trail 15% from +10%, 20% from +30%', ((10, 15), (30, 20)), Q),
        ('1/4 at +10%; trail 15% from +10%, 10% from +30%', ((10, 15), (30, 10)), Q),
        ('1/4 at +10%; trail 15% from +10%, 10% from +50%', ((10, 15), (50, 10)), Q),
        ('1/4 at +10%; trail 15% from +10%, 20% from +30%, 10% from +60%', ((10, 15), (30, 20), (60, 10)), Q),
        ('1/4 at +10%; trail 10% from +10%', ((10, 10),), Q),
        ('1/4 at +10%; trail 15% from +10%', ((10, 15),), Q),
        ('1/4 at +10%; trail 20% from +10%', ((10, 20),), Q),
        ('1/4 at +10%; trail 10% from +10%, 15% from +30%', ((10, 10), (30, 15)), Q),
        ('1/4 at +10%, 1/4 at +30%; trail 15% / 20% from +30%', ((10, 15), (30, 20)), ((10.0, 0.25), (30.0, 0.25))),
        ('1/4 at +10%, 1/4 at +30%, 1/4 at +50%; trail 15% / 20% from +30%', ((10, 15), (30, 20)),
         ((10.0, 0.25), (30.0, 0.25), (50.0, 0.25))),
        ('1/4 at +10%, 1/4 at +30%; trail 15% from +10%, 10% from +30%', ((10, 15), (30, 10)), ((10.0, 0.25), (30.0, 0.25))),
        ('half at +10%; trail 15% / 20% from +30%', ((10, 15), (30, 20)), ((10.0, 0.5),)),
    )
    print('\nthe exit (the buy and the POPs the same)')
    print(head)
    for label, steps, ladder in exits:
        print(row(label, trades(cands, steps, ladder)))

    AS_SET = ((10, 15), (30, 20))
    base = trades(cands, AS_SET)
    print('\nthe buys under the exit as set, by the POP\'s band (its width three candles before the POP candle)')
    print(head)
    for lo, hi in ((0, 6), (6, 9.6), (9.6, 15), (15, 25), (25, 1e9)):
        print(row(f'band {lo:g}–{hi if hi < 1e9 else "…"}%', [t for t in base if t['bb_w'] is not None and lo < t['bb_w'] <= hi or (lo == 0 and t['bb_w'] is not None and t['bb_w'] == 0)]))
    print(row('no band reading', [t for t in base if t['bb_w'] is None]))
    print('\nthe band\'s limit as a rule (asked before the counts; the exit as set)')
    print(head)
    print(row('no limit (as set: maxBandWidthPct 0)', base))
    for lim in (9.6, 15, 20, 30):
        print(row(f'band no wider than {lim:g}%', trades(cands, AS_SET, want=lambda c, lim=lim: c['bb_w'] is not None and c['bb_w'] <= lim + 1e-9)))
    print(row('only bands wider than 9.6% (the ones the limit cuts)', trades(cands, AS_SET, want=lambda c: c['bb_w'] is not None and c['bb_w'] > 9.6)))


if __name__ == '__main__':
    main()
