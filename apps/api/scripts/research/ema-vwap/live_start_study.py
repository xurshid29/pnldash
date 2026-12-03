"""The first live account: one channel, one range, $100 a trade, $1,500 a day. Which channel? A replica of both.

The operator, 2026-12-03, about the first real account ($1,500-1,600): "maybe, we should keep POP and BK separately, with
one big range and 1500 daily total with $100 for each trade, for each channel? ... with live account, for the
beginning, keep only one channel (better one), and it's OK even if the profit will be too small."

Both channels as the helper runs them now, on 3-minute candles built from its TWS one-minute ones:
  POP  pop_break_exit_study.py's buy (a buy stop 1% over the POP candle's high, limit 1% over it, 15 minutes; one trade
       a stock a day) and the POPs' exit (a quarter at +10%, the stop -10% to the entry at +10%, the rest trailing 15%
       from +10% and 10% from +40%);
  BK   bk_close_study.py's 3-minute BK (any POP, the BACK's candle closing above the basis, bought from that close +
       0.5% for a minute; the next BK of a stock once its last is over) with the POP's exit and the BKs' own trail
       (15% from +10%, 20% from +30%).
Each channel alone, under three plans: as set (three ranges 04:00-05:00, 07:00-09:30, 09:30-16:00, five trades each,
$400 a trade), the same ranges with $100 a trade, and the operator's (one range 04:00-16:00, fifteen trades a day by the
fills = $1,500 a day at $100 a trade). The trades of a day are counted by the time they filled.

Net = after commissions, two estimates:
  Fixed   IBKR Pro Fixed: $0.005 a share, at least $1, at most 1% of the order's value (floor_study.py's);
  Tiered  IBKR Pro Tiered, roughly: $0.0035 a share, at least $0.35, at most 1% of the value, plus about $0.003 a
          share in exchange fees (0.3% of the value under $1) and $0.0002 clearing (a rough estimate; IBKR's page has
          the real schedule).
A trade with a quarter sold is three orders (buy, the quarter, the rest); one stopped out before +10% is two.
Slippage: 1% on a stop, as in the other studies; real fills on these stocks can be worse.

Usage: python3 -I -B live_start_study.py <the helper's candles folder>
"""
import collections
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import bk_close_study as bk  # noqa: E402
import pop_break_exit_study as px  # noqa: E402
import pop_tf_study as pt  # noqa: E402
from bk_tf_study import load, minute_of  # noqa: E402

POP_STEPS = ((10, 15), (40, 10))                # auto.trailSteps
BK_STEPS = ((10.0, 15.0), (30.0, 20.0))         # auto.backTrailSteps
THREE = ((240, 300), (420, 570), (570, 960))
ONE = ((240, 960),)
PLANS = (('as set: 3 ranges x 5, $400', THREE, 5, 400),
         ('3 ranges x 5, $100', THREE, 5, 100),
         ('one range 04:00-16:00, 15 a day, $100', ONE, 15, 100))
SPLITS = (('3 ranges x 2, $250 (6 a day)', THREE, 2, 250),
          ('one range, 5 a day, $300', ONE, 5, 300),
          ('one range, 7 a day, $200', ONE, 7, 200),
          ('one range, 10 a day, $150', ONE, 10, 150))
HOURS = (('04:00-05:00', 240, 300), ('05:00-07:00', 300, 420), ('07:00-09:30', 420, 570), ('09:30-16:00', 570, 960))


def fixed(qty, price):
    return min(max(1.0, 0.005 * qty), 0.01 * qty * price) if qty > 0 else 0.0


def tiered(qty, price):
    if qty <= 0:
        return 0.0
    value = qty * price
    exchange = 0.003 * value if price < 1 else 0.003 * qty
    return min(max(0.35, 0.0035 * qty), 0.01 * value) + exchange + 0.0002 * qty


def fees(t, amount, fee):
    """The trade's commissions in $ for a buy of `amount`."""
    E = t['E']
    qty = max(1, int(amount / E))
    out = E * (1 + t['pct'] / 100)
    if t['how'] in ('stop at the entry', 'trailing stop') or t.get('quarter'):
        q = qty // 4
        return fee(qty, E) + fee(q, E * 1.1) + fee(qty - q, out)
    return fee(qty, E) + fee(qty, out)


def pop_trades(data, ranges, per):
    pt.RANGES, pt.PER_RANGE = ranges, per
    return px.trades(px.pops(data), POP_STEPS)


def bk_trades(data, closes, ranges, per):
    bk.RANGES, bk.PER_RANGE, bk.STEPS = ranges, per, BK_STEPS
    bk.in_ranges = lambda t: any(lo <= minute_of(t) < hi for lo, hi in ranges)
    base = dict(len=15, up=10.0, tol=0.0, wait=20)
    return bk.trades(bk.candidates(data, closes, 3, base, True), 'close', 'pop', several=True)


def main():
    folder = sys.argv[1]
    data, closes = load(folder), bk.regular_closes(folder)
    days = sorted({d for _, d in data})
    print(f"{len(data)} stock-days, {days[0]} → {days[-1]}; $ = gross / net after Fixed / net after Tiered; by day: net after Fixed")
    head = (f"  {'':<48}{'trades':>6} {'win':>5} {'avg':>7} {'gross':>7} {'Fixed':>7} {'Tiered':>7} {'no best 2':>9} {'fees/trade':>10}"
            f" {'days +':>6}   " + ' / '.join(f'{d:%m-%d}' for d in days))

    def row(label, trs, amount):
        if not trs:
            return f'  {label:<48}{0:>6}'
        k = amount / 100
        gross = [k * t['pct'] for t in trs]
        f_net = [k * t['pct'] - fees(t, amount, fixed) for t in trs]
        t_net = [k * t['pct'] - fees(t, amount, tiered) for t in trs]
        best2 = sorted(f_net, reverse=True)[2:]
        per = [sum(n for n, t in zip(f_net, trs) if t['day'] == d) for d in days]
        win = sum(n > 0 for n in f_net)
        return (f"  {label:<48}{len(trs):>6} {100 * win / len(trs):>4.0f}% {statistics.fmean(t['pct'] for t in trs):>+6.2f}% "
                f"{sum(gross):>+6.0f}$ {sum(f_net):>+6.0f}$ {sum(t_net):>+6.0f}$ {sum(best2):>+8.0f}$ "
                f"{statistics.fmean(fees(t, amount, fixed) for t in trs):>9.2f}$ {sum(x > 0 for x in per):>3}/{len(days)}   "
                + ' / '.join(f'{x:+.0f}' for x in per))

    print('\n(win = in profit after Fixed commissions)')
    print(head)
    kept = {}
    for label, ranges, per, amount in PLANS:
        p = pop_trades(data, ranges, per)
        b = bk_trades(data, closes, ranges, per)
        kept[label] = (p, b)
        print(row('POP  ' + label, p, amount))
        print(row('BK   ' + label, b, amount))
        print()

    print("the same $1,500 a day, split another way (each channel alone)")
    print(head)
    for label, ranges, per, amount in SPLITS:
        print(row('POP  ' + label, pop_trades(data, ranges, per), amount))
        print(row('BK   ' + label, bk_trades(data, closes, ranges, per), amount))
        print()

    print("every trade by its New York hour, no counts at all, $100 a trade")
    print(head)
    p, b = pop_trades(data, ONE, 10**6), bk_trades(data, closes, ONE, 10**6)
    for name, trs, key in (('POP', p, 'j'), ('BK', b, 'k')):
        for lab, lo, hi in HOURS:
            print(row(f'{name}  {lab}', [t for t in trs if lo <= minute_of(t['one'][t[key]]['t']) < hi], 100))
        print()

    for label in (PLANS[1][0], PLANS[2][0]):
        for name, trs in zip(('POP', 'BK'), kept[label]):
            count = collections.Counter(t['day'] for t in trs)
            hours = collections.Counter()
            for t in trs:
                m = minute_of(t['one'][t['j' if 'j' in t else 'k']]['t'])
                hours['04-05' if m < 300 else '05-07' if m < 420 else '07-09:30' if m < 570 else '09:30-16'] += 1
            print(f"  {name}, {label}: trades a day " + ', '.join(f'{d:%m-%d} {count[d]}' for d in days)
                  + '; by New York hour ' + ', '.join(f'{h} {hours[h]}' for h in ('04-05', '05-07', '07-09:30', '09:30-16'))
                  + f"; still open at the file's end {sum(t['how'] == 'open at the end' for t in trs)}")


if __name__ == '__main__':
    main()
