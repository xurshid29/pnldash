"""The Percentage Volume Oscillator (PVO) on the POP trades: is it worth an exit, or a condition of the buy?

The operator, 2026-12-05, with TradingView's PVO (12 26 9) under the 3-minute chart of VRAX of the day before (bought on
its POP, stopped ten minutes later): "What is this indicator, and can it help us improve our exit rules (maybe enter
rules as well)?"

The PVO is the MACD's arithmetic on volume instead of price:

  PVO       = 100 x (EMA 12 of volume - EMA 26 of volume) / EMA 26 of volume     over zero = the last candles traded more
                                                                                 than the longer average
  signal    = EMA 9 of the PVO
  histogram = PVO - signal                                                       over zero = volume still building

It says how much is trading against the stock's own recent past, and nothing about which way the price goes.

The trades are pop_early_exit_study.py's: the POPs and the buy as the helper runs them (3-minute candles, pop 10%, the 12%
rule, yellow, $0.50 and over, 04:00-16:00 New York, a buy stop 1% over the POP candle's high for 15 minutes, one trade a
stock a day), the exit as set (all at +20%, stop -10%), played on one-minute candles; the PVO is on the 3-minute candles,
as on the operator's chart, and a sign is asked at a 3-minute candle's close and sold at the next one-minute open.

1. As an exit. Each sign with the trade's own stop and target standing:
     the PVO line under its signal            volume is fading
     the PVO histogram falls two candles      it has begun to
     the PVO under zero                       the last candles trade less than the longer average
     a red candle with the PVO over its signal / rising    the price falls while volume builds (selling)
   "..., in loss" = only while the last close is under the buy's price.
2. As a condition of the buy. The same fills sorted by what the PVO read at the POP candle's close (the moment the alert
   is sent): the PVO itself, the PVO of the candle before (was the stock quiet before it popped?), the histogram, and
   whether the PVO was still rising; then the plan (5 a day) with the best-looking of them as a rule.

3. The PVO on one-minute candles as an exit (the operator, the same day, with the PVO's timeframe set to 1 minute under the
   3-minute chart: "what if we set PVO's timeframe to 1min, and exit when it's histogram becomes red?"). Red = the
   histogram under zero, the PVO line under its signal. Asked at every one-minute close after the buy:
     the 1m histogram red                     sold at the first close that shows it (it can be red already at the buy)
     the 1m histogram turns red               only after a close since the buy has shown it green
     red two candles running
   each also "in loss" only.

`--own` keeps only the stock-days whose file is in that day's own folder (see pop_early_exit_study.py); `--pess` counts
the low of the buy's own one-minute candle as after the buy; `--slip N` the slippage on a stop and an early exit.

Usage: python3 -I -B pop_pvo_study.py <the helper's candles folder> [--own] [--pess] [--slip 3]
"""
import argparse
import collections
import datetime
import glob
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import live_start_study as ls  # noqa: E402
import pop_break_study as pb  # noqa: E402
import pop_early_exit_study as ee  # noqa: E402
import pop_tf_study as pt  # noqa: E402
from bk_tf_study import load  # noqa: E402


def pvo_of(bars, fast=12, slow=26, sig=9):
    """TradingView's PVO on these candles → (pvo, signal, histogram), None where the slow average is zero."""
    v = [b['v'] for b in bars]
    f, s = ee.ema(v, fast), ee.ema(v, slow)
    pvo = [None if b <= 0 else 100.0 * (a - b) / b for a, b in zip(f, s)]
    signal, e, k = [], None, 2 / (sig + 1)
    for x in pvo:
        if x is not None:
            e = x if e is None else e + k * (x - e)
        signal.append(e)
    return pvo, signal, [None if p is None or q is None else p - q for p, q in zip(pvo, signal)]


def with_pvo(cands, data=None):
    """Each candidate gets the PVO of its 3-minute candles and, with `data`, the histogram of the PVO on the file's
    one-minute candles (both days, as TradingView's runs on), lined up with the day's own candles (`one`)."""
    seen, fine = {}, {}
    for c in cands:
        key = id(c['bars'])
        if key not in seen:
            seen[key] = pvo_of(c['bars'])
        c['pvo'], c['pvo_sig'], c['pvo_hist'] = seen[key]
        if data is not None:
            k = (c['tk'], c['day'])
            if k not in fine:
                rows = data[k]
                hist = pvo_of(rows)[2]
                at = {r['t']: h for r, h in zip(rows, hist)}
                fine[k] = [at.get(r['t']) for r in c['one']]
            c['pvo1_hist'] = fine[k]
    return cands


def under_signal(c, b, s):
    h = c['pvo_hist'][b]
    return h is not None and h < 0


def hist_falls(c, b, s):
    h = c['pvo_hist']
    return None not in (h[b], h[b - 1], h[b - 2]) and h[b] < h[b - 1] < h[b - 2]


def under_zero(c, b, s):
    p = c['pvo'][b]
    return p is not None and p < 0


def red_on_building(c, b, s):
    bar, h = c['bars'][b], c['pvo_hist'][b]
    return bar['c'] < bar['o'] and h is not None and h > 0


def red_on_rising(c, b, s):
    bar, p = c['bars'][b], c['pvo']
    return bar['c'] < bar['o'] and p[b] is not None and p[b - 1] is not None and p[b] > p[b - 1]


def red_1m(c, k):
    h = c['pvo1_hist'][k]
    return h is not None and h < 0


def red_twice_1m(c, k):
    h = c['pvo1_hist']
    return k >= 1 and h[k] is not None and h[k - 1] is not None and h[k] < 0 and h[k - 1] < 0


def turns_red_1m(in_loss=False):
    """The 1m histogram under zero after a close since the buy has shown it at or over zero."""
    def rule(c):
        state = {'green': False}

        def sign(k):
            h = c['pvo1_hist'][k]
            if h is None:
                return False
            if h >= 0:
                state['green'] = True
                return False
            return state['green'] and (not in_loss or c['one'][k]['c'] < c['E'])
        return None, sign
    return rule


RULES_1M = (
    ('as set: stop -10%, nothing else', None),
    ('the 1m PVO histogram red', ee.on_1m(red_1m)),
    ('the 1m PVO histogram red, in loss', ee.on_1m(red_1m, True)),
    ('the 1m PVO histogram turns red (green first)', turns_red_1m()),
    ('the 1m PVO histogram turns red, in loss', turns_red_1m(True)),
    ('the 1m PVO histogram red two candles running', ee.on_1m(red_twice_1m)),
    ('the 1m histogram red two candles, in loss', ee.on_1m(red_twice_1m, True)),
)

RULES = (
    ('as set: stop -10%, nothing else', None),
    ('the PVO line under its signal', ee.on_3m(under_signal)),
    ('the PVO line under its signal, in loss', ee.on_3m(under_signal, True)),
    ('the PVO histogram falls two candles', ee.on_3m(hist_falls)),
    ('the PVO histogram falls two candles, in loss', ee.on_3m(hist_falls, True)),
    ('the PVO under zero', ee.on_3m(under_zero)),
    ('the PVO under zero, in loss', ee.on_3m(under_zero, True)),
    ('a red candle, the PVO over its signal', ee.on_3m(red_on_building)),
    ('a red candle, the PVO over its signal, in loss', ee.on_3m(red_on_building, True)),
    ('a red candle, the PVO rising', ee.on_3m(red_on_rising)),
    ('a red candle, the PVO rising, in loss', ee.on_3m(red_on_rising, True)),
)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('candles')
    ap.add_argument('--own', action='store_true')
    ap.add_argument('--pess', action='store_true')
    ap.add_argument('--slip', type=float, default=1.0)
    args = ap.parse_args()
    ee.SLIP, ee.PESS = args.slip, args.pess
    data = load(args.candles)
    if args.own:
        own = {(os.path.basename(f)[:-5], datetime.date.fromisoformat(os.path.basename(os.path.dirname(f)))) for f in glob.glob(os.path.join(args.candles, '*', '*.json'))}
        data = {k: v for k, v in data.items() if k in own}
    pt.RANGES = ls.ONE
    cands = with_pvo(ee.pops(data), data)
    days = sorted({c['day'] for c in cands})
    filled = []
    for c in cands:
        f = pb.stop_buy(c, c['high'] * 1.01, 15)
        if f is not None:
            filled.append(dict(c, j=f[0], E=f[1]))
    filled.sort(key=lambda c: (c['one'][c['j']]['t'], c['sent']))

    def chosen(per_day, want=lambda c: True):
        taken, n, out = set(), collections.Counter(), []
        for c in filled:
            key = (c['tk'], c['day'])
            if key in taken or not want(c) or (per_day and n[c['day']] >= per_day):
                continue
            taken.add(key)
            n[c['day']] += 1
            out.append(c)
        return out

    net_of = lambda c, pct, how: 3 * pct - ls.fees(dict(E=c['E'], pct=pct, how=how, quarter=False), 300, ls.fixed)
    print(f"{len(data)} stock-days{' (their own day\'s files only)' if args.own else ''}, {days[0]} → {days[-1]}; {len(cands)} yellow POPs the rule takes, "
          f"{len(filled)} buys that would fill; $300 a trade, all at +{ee.TP:g}%, stop -{ee.SL:g}%; slippage {ee.SLIP:g}%"
          f"{'; the low of the buy\'s own minute counts' if ee.PESS else ''}; net after commissions; the PVO (12 26 9) on 3-minute candles")

    def exits(title, rules):
      print(f'\n{title}')
      for per_day, lab in ((5, 'the plan: 5 a day'), (None, 'every fill (one trade a stock a day)')):
        trs = chosen(per_day)
        base = [ee.play(c, None) for c in trs]
        stopped = [i for i, (_, how) in enumerate(base) if how == 'stop']
        won = [i for i, (_, how) in enumerate(base) if how == 'take-profit']
        print(f"\n  {lab}: {len(trs)} trades; as set {len(won)} reach +{ee.TP:g}%, {len(stopped)} are stopped, {len(trs) - len(won) - len(stopped)} still open at the day's end")
        print(f"  {'':<48}{'win':>5} {'net':>7} {'no best 2':>9} {'days +':>6}   {'losers sold first':>22}   {'winners sold first':>22}   "
              + ' / '.join(f'{d:%m-%d}' for d in days))
        for name, rule in rules:
            got = [ee.play(c, rule) for c in trs]
            net = [net_of(c, pct, how) for c, (pct, how) in zip(trs, got)]
            per = [sum(n for n, c in zip(net, trs) if c['day'] == d) for d in days]
            cut = [got[i][0] for i in stopped if got[i][1] != 'stop' or got[i][0] > base[i][0] + 0.01]
            hurt = [got[i][0] for i in won if got[i][1] != 'take-profit']
            cut_s = f"{len(cut):>2} of {len(stopped):<2} at {statistics.fmean(cut):+5.1f}%" if cut else f" 0 of {len(stopped):<2}          "
            hurt_s = f"{len(hurt):>2} of {len(won):<2} at {statistics.fmean(hurt):+5.1f}%" if hurt else f" 0 of {len(won):<2}          "
            print(f"  {name:<48}{100 * sum(n > 0 for n in net) / len(net):>4.0f}% {sum(net):>+6.0f}$ {sum(sorted(net, reverse=True)[2:]):>+8.0f}$ "
                  f"{sum(x > 0 for x in per):>3}/{len(days)}   {cut_s:>22}   {hurt_s:>22}   " + ' / '.join(f'{x:+.0f}' for x in per))

    exits('1. THE PVO AS AN EXIT (on 3-minute candles)', RULES)

    print('\n2. THE PVO AT THE POP, AS A CONDITION OF THE BUY (every fill, the exit as set)')
    trs = chosen(None)
    got = [ee.play(c, None) for c in trs]
    net = [net_of(c, pct, how) for c, (pct, how) in zip(trs, got)]

    def reading(c, name, back=0):
        x = c[name][c['pi'] - back] if c['pi'] - back >= 0 else None
        return x

    def table(title, value, cuts):
        rows = [(value(c), n, how) for c, n, (_, how) in zip(trs, net, got)]
        known = [r for r in rows if r[0] is not None]
        print(f"\n  {title}: {len(known)} fills with a reading (median {statistics.median(r[0] for r in known):+.0f})")
        print(f"    {'':<22}{'trades':>6} {'win':>5} {'+20%':>5} {'stop':>5} {'net':>7} {'a trade':>8}")
        edges = [None] + list(cuts) + [None]
        for lo, hi in zip(edges, edges[1:]):
            part = [r for r in known if (lo is None or r[0] >= lo) and (hi is None or r[0] < hi)]
            lab = f"under {hi:g}" if lo is None else f"{lo:g} and over" if hi is None else f"{lo:g} to {hi:g}"
            if not part:
                print(f"    {lab:<22}{0:>6}")
                continue
            print(f"    {lab:<22}{len(part):>6} {100 * sum(r[1] > 0 for r in part) / len(part):>4.0f}% {sum(r[2] == 'take-profit' for r in part):>5} "
                  f"{sum(r[2] == 'stop' for r in part):>5} {sum(r[1] for r in part):>+6.0f}$ {statistics.fmean(r[1] for r in part):>+7.1f}$")

    values = sorted(reading(c, 'pvo') for c in trs if reading(c, 'pvo') is not None)
    q = lambda f: round(values[int(f * (len(values) - 1))], -1)
    table('the PVO at the POP candle', lambda c: reading(c, 'pvo'), sorted({q(0.25), q(0.5), q(0.75)}))
    table('the PVO of the candle before the POP candle (quiet before, or already busy?)', lambda c: reading(c, 'pvo', 1), (-20, 0, 20, 50))
    table('the PVO histogram at the POP candle', lambda c: reading(c, 'pvo_hist'), (0, 20, 40))
    table('the PVO against the candle before (rising = over 0)', lambda c: None if None in (reading(c, 'pvo'), reading(c, 'pvo', 1)) else reading(c, 'pvo') - reading(c, 'pvo', 1), (0, 20, 50))

    print('\n  the plan (5 a day) with a PVO condition on the buy, the exit as set')
    print(f"    {'':<46}{'trades':>6} {'win':>5} {'net':>7} {'no best 2':>9} {'days +':>6}   " + ' / '.join(f'{d:%m-%d}' for d in days))
    med = statistics.median(values)
    conds = (('every POP (the plan as it runs)', lambda c: True),
             (f'the PVO at the POP {med:.0f} and over (the upper half)', lambda c: reading(c, 'pvo') is not None and reading(c, 'pvo') >= med),
             (f'the PVO at the POP under {med:.0f} (the lower half)', lambda c: reading(c, 'pvo') is not None and reading(c, 'pvo') < med),
             ('the PVO before the POP candle under zero (quiet)', lambda c: reading(c, 'pvo', 1) is not None and reading(c, 'pvo', 1) < 0),
             ('the PVO before the POP candle zero and over (busy)', lambda c: reading(c, 'pvo', 1) is not None and reading(c, 'pvo', 1) >= 0),
             ('the PVO histogram over zero at the POP', lambda c: reading(c, 'pvo_hist') is not None and reading(c, 'pvo_hist') > 0),
             ('the PVO rising at the POP', lambda c: None not in (reading(c, 'pvo'), reading(c, 'pvo', 1)) and reading(c, 'pvo') > reading(c, 'pvo', 1)))
    for name, want in conds:
        part = chosen(5, want)
        if not part:
            print(f"    {name:<46}{0:>6}")
            continue
        res = [ee.play(c, None) for c in part]
        nn = [net_of(c, pct, how) for c, (pct, how) in zip(part, res)]
        per = [sum(n for n, c in zip(nn, part) if c['day'] == d) for d in days]
        print(f"    {name:<46}{len(part):>6} {100 * sum(n > 0 for n in nn) / len(nn):>4.0f}% {sum(nn):>+6.0f}$ {sum(sorted(nn, reverse=True)[2:]):>+8.0f}$ "
              f"{sum(x > 0 for x in per):>3}/{len(days)}   " + ' / '.join(f'{x:+.0f}' for x in per))

    exits('3. THE PVO ON ONE-MINUTE CANDLES AS AN EXIT ("exit when its histogram becomes red")', RULES_1M)
    at_buy = [c['pvo1_hist'][c['j']] for c in chosen(None)]
    known = [h for h in at_buy if h is not None]
    print(f"\n  the 1m histogram at the close of the buy's own minute (every fill): red on {sum(h < 0 for h in known)} of {len(known)}"
          f" (the buy comes up to 15 minutes after the POP candle, and on one-minute candles the surge is over by then)")


if __name__ == '__main__':
    main()
