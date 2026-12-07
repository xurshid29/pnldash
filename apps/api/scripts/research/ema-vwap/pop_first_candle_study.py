"""A POP in the stock's first candles of the day: its volume reading leans on yesterday's candles.

The operator, 2026-12-07, on MXCT (the day's first candle one premarket print, yellow because the two candles before
it were yesterday's closing ones): "yes, lets measure it first". The script's reading (v49) is the largest volume among
the POP candle and the TWO CANDLES BEFORE IT over the average of the 20 before those three; 10 or more is yellow. In
the stock's first or second candle of a day those "two before" are the day before's last candles.

  the fix measured   the two candles before count only when they are of the same day as the POP candle; the base (the
                     20 before the three) stays as it is. A reading can only fall: a yellow POP stays yellow or turns
                     gray, no gray one turns yellow.
  the POPs           the yellow POPs the plan takes, from the replica on the helper's 3-minute candles
                     (pop_early_exit_study.pops: 04:00-16:00 New York, the pop 12%+, the price $0.50+).
  the trades         the plan's: a buy stop 1% over the POP candle's high for 15 minutes, all at +20%, stop -10%, $300,
                     one trade a stock a day; the first 5 fills a day, and every fill.

Usage: python3 -I -B pop_first_candle_study.py <the helper's candles folder> [--pess]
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

VOL_MIN = 10.0
TASHKENT = datetime.timezone(datetime.timedelta(hours=5))


def readings(c):
    """(the candle's number among the stock's candles of that day, the script's reading, the reading with only the
    day's own candles in the top) for the POP candle of candidate c."""
    bars, i = c['bars'], c['pi']
    day = bars[i]['t'].date()
    nth = sum(1 for b in bars[max(0, i - 2):i + 1] if b['t'].date() == day)        # 1, 2, or 3 = the third or later
    base = statistics.fmean(b['v'] for b in bars[i - 22:i - 2]) if i >= 22 else None
    top = max(b['v'] for b in bars[max(0, i - 2):i + 1])
    own = max(b['v'] for b in bars[max(0, i - 2):i + 1] if b['t'].date() == day)
    ratio = lambda x: None if base is None else (x / base if base > 0 else (float('inf') if x > 0 else 0.0))
    return nth, ratio(top), ratio(own)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('candles')
    ap.add_argument('--pess', action='store_true')
    ap.add_argument('--list', action='store_true')
    args = ap.parse_args()
    ee.PESS = args.pess
    ee.TP = 20.0
    data = load(args.candles)
    own = {(os.path.basename(f)[:-5], datetime.date.fromisoformat(os.path.basename(os.path.dirname(f)))) for f in glob.glob(os.path.join(args.candles, '*', '*.json'))}
    data = {k: v for k, v in data.items() if k in own}
    days = sorted({d for _, d in data})
    pt.RANGES = ls.ONE
    cands = ee.pops(data)
    for c in cands:
        c['nth'], c['x'], c['x_own'] = readings(c)
        c['early'] = c['nth'] <= 2
        c['falls'] = c['early'] and not (c['x_own'] is not None and c['x_own'] >= VOL_MIN)
        f = pb.stop_buy(c, c['high'] * 1.01, 15)
        c['j'], c['E'] = f if f is not None else (None, None)
    odd = sum(1 for c in cands if not (c['x'] is not None and c['x'] >= VOL_MIN))
    print(f"{len(data)} stock-days (their own day's files), {days[0]} → {days[-1]}; {len(cands)} yellow POPs the plan takes"
          f"{f' ({odd} of them not yellow by this script: the replica and this reading differ there)' if odd else ''}; $300 a trade, net after commissions"
          f"{'; the buy minute counted against the trade' if args.pess else ''}")
    early = [c for c in cands if c['early']]
    print(f"\n1. HOW MANY: in the stock's first or second candle of its day {len(early)} of {len(cands)} "
          f"({', '.join(f'{d:%m-%d} {sum(c['day'] == d for c in early)}' for d in days)})")
    print(f"   with only the day's own candles in the reading: {sum(not c['falls'] for c in early)} stay yellow, {sum(c['falls'] for c in early)} turn gray")
    falls = [c for c in early if c['falls']]
    if falls:
        print(f"   those that turn gray: the script's reading a median {statistics.median(c['x'] for c in falls if c['x'] != float('inf')):.0f}x, "
              f"their own candles' {statistics.median(c['x_own'] or 0 for c in falls):.1f}x")

    net_of = lambda c, pct, how: 3 * pct - ls.fees(dict(E=c['E'], pct=pct, how=how, quarter=False), 300, ls.fixed)

    def picked(per_day, keep):
        taken, n, out = set(), collections.Counter(), []
        for c in sorted((c for c in cands if c['j'] is not None), key=lambda c: (c['one'][c['j']]['t'], c['sent'])):
            key = (c['tk'], c['day'])
            if key in taken or (per_day and n[c['day']] >= per_day) or not keep(c):
                continue
            taken.add(key)
            n[c['day']] += 1
            out.append(c)
        return out

    def show(name, trs, pops=None):
        lead = f"  {name:<58}{'' if pops is None else len(pops):>5}"
        if not trs:
            print(f"{lead}{0:>7}")
            return
        got = [ee.play(c, None) for c in trs]
        net = [net_of(c, pct, how) for c, (pct, how) in zip(trs, got)]
        per = [sum(n for n, c in zip(net, trs) if c['day'] == d) for d in days]
        print(f"{lead}{len(trs):>7} {100 * sum(n > 0 for n in net) / len(net):>4.0f}% {statistics.fmean(p for p, _ in got):>+6.1f}% {sum(net):>+6.0f}$ "
              f"{sum(sorted(net, reverse=True)[2:]):>+8.0f}$ {sum(x > 0 for x in per):>3}/{len(days)}   " + ' / '.join(f'{x:+.0f}' for x in per))
    head = f"  {'':<58}{'POPs':>5}{'trades':>7} {'win':>5} {'avg':>7} {'net':>7} {'no best 2':>9} {'days +':>6}   " + ' / '.join(f'{d:%m-%d}' for d in days)
    print("\n2. THE GROUPS, every fill (one trade a stock a day within the group)")
    print(head)
    for name, want in (('every yellow POP', lambda c: True),
                       ("in the stock's third candle of the day or later", lambda c: not c['early']),
                       ("in its first or second candle", lambda c: c['early']),
                       ("…yellow by its own candles too (stays)", lambda c: c['early'] and not c['falls']),
                       ("…yellow by yesterday's candles only (turns gray)", lambda c: c['falls'])):
        show(name, picked(None, want), [c for c in cands if want(c)])
    print("\n3. THE PLAN, as set and with the fix (a POP that turns gray is not bought; the stock's next yellow POP can be)")
    print(head)
    for per_day, lab in ((5, 'the first 5 fills a day'), (None, 'every fill')):
        show(f"as set, {lab}", picked(per_day, lambda c: True))
        show(f"with the fix, {lab}", picked(per_day, lambda c: not c['falls']))
    if args.list:
        print("\nthe POPs that turn gray (times Asia/Tashkent)")
        for c in sorted(falls, key=lambda c: c['sent']):
            res = 'no fill'
            if c['j'] is not None:
                pct, how = ee.play(c, None)
                res = f"bought {c['E']:.4g}, {pct:+.1f}% {how}"
            x = '∞' if c['x'] == float('inf') else f"{c['x']:.0f}x"
            print(f"  {c['sent'].astimezone(TASHKENT):%m-%d %H:%M} {c['tk']:<5} candle {c['nth']} of its day, reading {x} → {c['x_own'] or 0:.1f}x: {res}")


if __name__ == '__main__':
    main()
