"""The white lines' breaks on any candle and band: line10_study.py's pattern with the timeframe and the length as settings.

The operator, 2026-12-08, after the 10-minute / length 10 measurement: "ok, can we change timeframe to 1 hour and bb
length to 20 and measure it with the first version what I explained?" (the first version: a push through the Bollinger
upper band, red candles back to around the basis, then the break of the level the drop began at).

line10_study.py's own machine (the script's BRK section: `white_lines`, `candidates`, `take`): candles of --tf minutes
built from the traded one-minute candles (04:00-20:00 New York, on the clock), a band of --n candles with an SMA or the
script's EMA basis; a buy stop at the line (or --over % over it) while it stands; counted only after the stock's first
real POP alert of the day (the candle files are of stocks that popped); one trade a stock at a time; $300, net.

  W        every white line (the pullback within 1% of the basis, or a fall of 5% from the push's high)
  P x%     the order placed only once a pullback candle's low has come within x% of the basis
  B        the script's own BRK mark, purple (strong) only

A file holds the stock's day and the trading day before, so a band of 20 one-hour candles exists only from the fifth
hour of the day at best, and a line that the script would carry from an earlier day is not there: the first table
says how many stock-days have a band at all, and from which hour. `--carry`: a line lives through the night (the script
starts over each day).

Usage: python3 -I -B line_tf_study.py <the helper's logs folder> [--tf 60] [--n 20] [--basis sma|ema|both] [--over 0] [--carry] [--list W]
"""
import argparse
import collections
import datetime
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import line10_study as L  # noqa: E402

TEN = ('plan', 10.0, 10.0, False)
DEFS = ('W', 'P1', 'P3', 'P5', 'P10', 'Bpurple')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs')
    ap.add_argument('--alerts', default=os.path.join(L.HERE, 'data', 'pop_brk_live_1208.csv'))
    ap.add_argument('--to', default='2026-12-07')
    ap.add_argument('--tf', type=int, default=60)
    ap.add_argument('--n', type=int, default=20)
    ap.add_argument('--basis', default='both', choices=('sma', 'ema', 'both'))
    ap.add_argument('--over', type=float, default=0.0)
    ap.add_argument('--carry', action='store_true')
    ap.add_argument('--list', default='')
    args = ap.parse_args()
    L.OVER = args.over
    last_day = datetime.date.fromisoformat(args.to)
    first, _, popped = L.first_pops(args.alerts, args.logs)
    _, _, ctxs, _ = L.contexts(args.logs, first, popped)
    days = sorted({c['day'] for c in ctxs if c['day'] <= last_day})
    ctxs = [c for c in ctxs if c['day'] in days]
    print(f"{len(ctxs)} stock-days on {len(days)} days ({', '.join(f'{d:%m-%d}' for d in days)}); candles of {args.tf} minutes, band {args.n} / 2; "
          f"a buy stop {'at' if not args.over else f'{args.over:g}% over'} the line; after the stock's first POP alert; $300 a trade, net"
          f"{'; a line lives through the night' if args.carry else ''}")

    for kind in (('sma', 'ema') if args.basis == 'both' else (args.basis,)):
        cfg = dict(L.BASE, tf=args.tf, n=args.n, kind=kind, carry=args.carry)
        # how much band there is to judge with
        have, hours = 0, collections.Counter()
        for c in ctxs:
            bars, basis, _, _ = L.signal(c, args.tf, args.n, kind)
            own = [i for i, b in enumerate(bars) if b['t'].date() == c['day'] and basis[i] is not None]
            if own:
                have += 1
                hours[bars[own[0]]['t'].hour] += 1
        print(f"\n=== the band's basis: {kind.upper()} ===")
        print(f"  stock-days with a band at some time of their day: {have} of {len(ctxs)}; its first candle of the day starts at (New York hour: stock-days) "
              + ', '.join(f'{h:02d}h: {n}' for h, n in sorted(hours.items())))
        print(f"  {'':<34}{'lines/day':>10} {'fills':>6}   {'FIVE A DAY: n':>14} {'win':>4} {'net':>7} {'-best2':>7} {'d+':>4} | {'plain':>6} | {'+10/-10':>12}"
              f"    {'EVERY FILL: n':>14} {'win':>4} {'net':>7} {'d+':>4} | {'plain':>6} | {'+10/-10':>12}   by day, every fill")
        for name in DEFS:
            cands, n_lines, _ = L.candidates(ctxs, cfg, name)
            part = L.keep(cands, days)
            per_day = sum(n_lines[d] for d in days) / len(days)
            cells = []
            for per in (5, None):
                a = L.summary(L.take(part, L.AS_SET, per), days)
                pl = L.summary(L.take(part, L.PLAIN, per), days)
                t10 = L.summary(L.take(part, TEN, per), days)
                if per:
                    cells.append(f"{a['n']:>14} {a['win']:>3.0f}% {a['net']:>+6.0f}$ {a['rest']:>+6.0f}$ {a['up']:>2}/{len(days)} | {pl['net']:>+5.0f}$ | {t10['win']:>3.0f}% {t10['net']:>+6.0f}$")
                else:
                    cells.append(f"{a['n']:>14} {a['win']:>3.0f}% {a['net']:>+6.0f}$ {a['up']:>2}/{len(days)} | {pl['net']:>+5.0f}$ | {t10['win']:>3.0f}% {t10['net']:>+6.0f}$   "
                                 + ' '.join(f'{x:>+5.0f}' for x in a['per']))
            print(f"  {L.NAME[name]:<34.34}{per_day:>10.1f} {len(part):>6}   {cells[0]}    {cells[1]}")
        # the look-ahead, for the reader: the same buys before the stock's first POP alert
        w = L.candidates(ctxs, cfg, 'W')[0]
        before = [f for f in L.keep(w, days, False) if not f['after']]
        if before:
            b = L.summary(L.take(before, L.AS_SET), days)
            print(f"  (W before the stock's first POP alert, not counted: {b['n']} trades, {b['win']:.0f}% in profit, {b['net']:+.0f}$: the look-ahead)")
        if args.list:
            print(f"\n  the trades of {L.NAME[args.list]} ({kind.upper()}), every fill, the exit as set; times Asia/Tashkent")
            for t in L.take(L.keep(L.candidates(ctxs, cfg, args.list)[0], days), L.AS_SET):
                f, c, ln = t['f'], t['f']['c'], t['f']['ln']
                bars = L.signal(c, args.tf, args.n, kind)[0]
                print(f"    {c['day']:%m-%d} {c['tk']:<6} line {ln['level']:<8.4g} drawn from {L.clock(bars[ln['touch']]['t'], '%H:%M')}  broken {L.clock(f['t'], '%H:%M')}  bought {f['E']:<8.4g}"
                      f" {t['pct']:>+6.1f}% {t['net']:>+7.2f}$  {L.ENDS.get(t['how'], t['how'])} at {L.clock(c['times'][t['k']], '%H:%M')}")


if __name__ == '__main__':
    main()
