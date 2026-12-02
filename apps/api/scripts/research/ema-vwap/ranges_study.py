"""The helper's three ranges against one, 04:00-16:00 New York: a replica of both channels on 3-minute candles.

The operator, 2026-12-02 (five BKs of the morning came between 05:00 and 07:00, outside the ranges): "maybe, we should
run it with only one range, from 14:00 to 02:00?" (Tashkent: 04:00-16:00 New York, the 05:00-07:00 gap included).
POPs as pop_waiting_study.py runs them (15 waiting), BKs as bk_close_study.py builds them, each channel its own counts.
First every trade by its hour with no counts, then the ranges as set against one range with 15 trades (the three ranges'
total) and with 5 (one range's budget as it is now).

Usage: python3 -I -B ranges_study.py <the helper's candles folder>
"""
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import bk_close_study as bk  # noqa: E402
import pop_tf_study as pt  # noqa: E402
import pop_waiting_study as pw  # noqa: E402
from bk_tf_study import load, minute_of  # noqa: E402

HOURS = (('04:00-05:00 (14-15 Tashkent)', 240, 300), ('05:00-07:00 (15-17, not traded now)', 300, 420),
         ('07:00-09:30 (17-19:30)', 420, 570), ('09:30-16:00 (19:30-02:00)', 570, 960))
SETUPS = (('now: 3 ranges, 5 trades each', ((240, 300), (420, 570), (570, 960)), 5),
          ('one range 04:00-16:00, 15 trades', ((240, 960),), 15),
          ('one range 04:00-16:00, 5 trades', ((240, 960),), 5))


def main():
    folder = sys.argv[1]
    data, closes = load(folder), bk.regular_closes(folder)
    days = sorted({d for _, d in data})
    base = dict(len=15, up=10.0, tol=0.0, wait=20)

    def row(label, trs):
        p = sorted((t['pct'] for t in trs), reverse=True)
        if not p:
            return f'  {label:<44}{0:>4}'
        per = ' / '.join(f"{sum(4 * t['pct'] for t in trs if t['day'] == d):+.0f}" for d in days)
        return (f'  {label:<44}{len(p):>4} {100 * sum(x > 0 for x in p) / len(p):>4.0f}% {statistics.fmean(p):>+6.1f}% '
                f'{sum(4 * x for x in p):>+6.0f}$ {sum(4 * x for x in p[2:]):>+6.0f}$   {per}')

    def run(ranges, per):
        pt.RANGES, pt.PER_RANGE = ranges, per
        bk.RANGES, bk.PER_RANGE = ranges, per
        bk.in_ranges = lambda t: any(lo <= minute_of(t) < hi for lo, hi in ranges)
        pops = pw.run(pw.pops(data, 3, base), 15)[0]
        bks = bk.trades(bk.candidates(data, closes, 3, base, True), 'close', 'pop', several=True)
        return pops, bks

    print(f'{len(data)} stock-days, {days[0]} → {days[-1]}; $400 a trade before commission; trades / win / avg / sum / no best 2 / '
          + ' / '.join(f'{d:%m-%d}' for d in days))
    pops, bks = run(((240, 1200),), 10**6)
    for name, trs, when in (('POP (3m, the helper rule)', pops, lambda t: minute_of(t['sent'])),
                            ('BK (3m, as built)', bks, lambda t: minute_of(t['one'][t['k']]['t']))):
        print(f'\n{name}: every trade by its New York hour, no counts')
        for lab, lo, hi in HOURS:
            print(row(lab, [t for t in trs if lo <= when(t) < hi]))
    print('\nas the helper would run it')
    for lab, ranges, per in SETUPS:
        p, b = run(ranges, per)
        print(row(lab + ': POP', p))
        print(row(lab + ': BK', b))
        print(row(lab + ': both', p + b))


if __name__ == '__main__':
    main()
