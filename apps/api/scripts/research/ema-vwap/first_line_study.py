"""The first white line of a stock's day, bought only when the stock's volume is high.

The operator, 2026-12-06, after the white lines' measurements (line_break_study.py: every line of a day, about even or
worse): "what if we enter only for the breakout of the 1st white line for the session, only if the ticker's volume data
is high?"

The lines are script v59's (section 11; line_break_study.lines_of, kept in step with pinesim.simulate_brk) on
`--tfs`-minute candles built from the helper's one-minute candles: the first push's high, drawn from the candle that
came back to the basis. A line appears at that candle's close.

  the first line   A. the first line that appears after the stock's first real POP alert of the day (`--pops`): the
                      stock is chosen with nothing from later. Under it, the part where that line is also the day's
                      first line at all, and the part where the day had drawn a line before the POP.
                   B. the day's first line, before the POP or not: what the chart shows. The stocks are in the files
                      because they popped later that day, so a line before the POP is a line in a stock known to move:
                      read B as the charts' own picture, not as a result.
  the buy          a buy stop `--overs` % over the line, resting from the moment the line appears until it goes without
                   a break (the script's "off": a close 3% under the basis, 60 candles), until a second line appears, or
                   the day ends (20:00 New York). It fills at the trigger, or at the open of a minute that opens over
                   it. One buy a stock a day.
  the exits        +20% / -10% (the helper's POP exit), +10% / -10%, +20% / -20% and +30% / -20% (the white lines' own
                   stop); what is still held at the day's last candle is sold at its close.
  the volume       four readings known when the line appears, one known at the buy:
                     the push's biggest candle against the 20 candles before it (the script's `pvol`)
                     that candle in dollars
                     the dollars traded in the day up to the line
                     the day's shares up to the line against the whole day before (the file holds it)
                     the dollars a minute in the 10 minutes before the buy
                   each cut into thirds of the first lines' buys, so no threshold is picked by its result.
  the control      the same stocks, 3 random minutes each after their first line appeared, the same exits.

`--hard`: the buy's own minute counts against the trade (its low sells at the stop, its high is no target).
$300 a trade, net after floor_study.py's commission estimate. Their own day's files only.

Usage: python3 -I -B first_line_study.py <the helper's candles folder> --pops <real_pops.csv> [--tfs 3,10] [--overs 0,1,3] [--hard] [--list]
"""
import argparse
import csv
import datetime
import glob
import os
import random
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import bk_close_study as bk  # noqa: E402
import live_start_study as ls  # noqa: E402
import pinesim  # noqa: E402
import session_high_study as sh  # noqa: E402
from bk_tf_study import load, aggregate, ET  # noqa: E402
from line_break_study import lines_of, run, TASHKENT  # noqa: E402

EXITS = ((('pop', (20.0, 10.0, False)), '+20% / -10%'), (('pop', (10.0, 10.0, False)), '+10% / -10%'),
         (('target', 20.0), '+20% / -20%'), (('target', 30.0), '+30% / -20%'))
STOP = 20.0                                                   # the 'target' exits' stop; the 'pop' ones carry their own
MINUTE = datetime.timedelta(minutes=1)


def net_of(t):
    return 3 * t['pct'] - ls.fees(dict(E=t['E'], pct=t['pct'], how='stop' if t['how'] == 'stop' else 'take-profit', quarter=False), 300, ls.fixed)


def cell(trs, days):
    if not trs:
        return f"{'none':>37}"
    net = [net_of(t) for t in trs]
    per = [sum(x for x, t in zip(net, trs) if t['day'] == d) for d in days]
    return (f"{len(trs):>4} {100 * sum(x > 0 for x in net) / len(net):>3.0f}% {sum(net):>+6.0f}$ {sum(sorted(net, reverse=True)[2:]):>+6.0f}$ "
            f"{statistics.fmean(net):>+6.2f} {sum(x > 0 for x in per)}/{len(days)}")


def thirds(vals):
    """The two cut points that split the values into three equal parts."""
    s = sorted(vals)
    return s[len(s) // 3], s[2 * len(s) // 3]


def money(x):
    return f"${x / 1e6:.1f}M" if x >= 1e6 else f"${x / 1e3:.0f}K" if x >= 1e4 else f"${x / 1e3:.1f}K"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('candles')
    ap.add_argument('--pops', required=True)
    ap.add_argument('--tfs', default='3,10')
    ap.add_argument('--overs', default='0,1,3')
    ap.add_argument('--hard', action='store_true')
    ap.add_argument('--list', action='store_true')
    args = ap.parse_args()
    overs = [float(x) for x in args.overs.split(',')]

    first_pop = {}
    for tk, ts, _tf, weak, _price in csv.reader(open(args.pops)):
        t = datetime.datetime.fromtimestamp(int(ts), ET)                 # the New York day: the files' and the candles' own
        if weak != 'true' or t.date() >= datetime.date(2026, 12, 2):       # before 12-02 only a yellow POP's stock was saved
            key = (tk, t.date())
            first_pop[key] = min(t, first_pop.get(key, t))
    data = load(args.candles)
    own = {(os.path.basename(f)[:-5], datetime.date.fromisoformat(os.path.basename(os.path.dirname(f)))) for f in glob.glob(os.path.join(args.candles, '*', '*.json'))}
    data = {k: v for k, v in data.items() if k in own and k in first_pop}
    regular = bk.regular_closes(args.candles)
    days = sorted({d for _, d in data})
    print(f"{len(data)} stock-days with a POP alert (their own day's files), {days[0]} → {days[-1]}; $300 a trade, net after commissions"
          f"{'; HARD COUNT: the buy minute counts against the trade' if args.hard else ''}")
    head = ''.join(f"   {w:^37}" for _, w in EXITS) + '\n' + ' ' * 62 + ''.join(f"   {'buys  win     net  less 2 a trade days':<37}" for _ in EXITS)

    for tf in [int(x) for x in args.tfs.split(',')]:
        rng = random.Random(7)
        got = {}                                                   # (row, over, exit index) → trades
        firsts, n_all, n_days_with = [], 0, 0

        def add(row, over, k, trs, **more):
            got.setdefault((row, over, k), []).extend(dict(t, **more) for t in trs)
        for (tk, day), rows in data.items():
            one_day = [r for r in rows if r['t'].date() == day]
            if not one_day:
                continue
            before = [r for r in rows if r['t'].date() < day]
            pc = sh.prev_close(regular, tk, day, one_day)
            seen = first_pop[(tk, day)]
            end = one_day[-1]['t'] + MINUTE
            lines = [ln for ln in lines_of(pinesim.with_session_vwap(aggregate(rows, tf)), tf) if ln['at'].date() == day]
            after = [ln for ln in lines if ln['at'] >= seen]
            n_all += len(after)
            if not lines:
                continue
            n_days_with += 1
            idx = {r['t']: i for i, r in enumerate(one_day)}

            def ctx(ln, nth):
                upto = [r for r in one_day if r['t'] < ln['at']]
                yday = sum(r['v'] for r in before)
                return dict(tk=tk, day=day, at=ln['at'], level=ln['level'], nth=nth, pvol=ln['pvol'], push=ln['push'],
                            usd_big=ln['vmax'] * ln['level'], usd_day=sum(r['v'] * r['c'] for r in upto),
                            rvol=sum(r['v'] for r in upto) / yday if yday > 0 else None,
                            gain=None if pc is None else (ln['level'] / pc - 1) * 100)

            def usd10(t):
                i = idx[t['t']]
                last = one_day[max(0, i - 10):i]
                return sum(r['v'] * r['c'] for r in last) / len(last) if last else None

            def one(ln, nxt, over, ex):
                until = min(x for x in (ln['off'], nxt['at'] if nxt else None, end) if x is not None)
                return run(one_day, [ln], over, STOP, ex, ln['at'], until, tf=tf, hard=args.hard)[:1]
            for over in overs:
                for k, (ex, _) in enumerate(EXITS):
                    add('every', over, k, run(one_day, after, over, STOP, ex, seen, end, tf=tf, hard=args.hard), tk=tk, day=day)
            if after:
                ln = after[0]
                nth = lines.index(ln) + 1
                c = ctx(ln, nth)
                firsts.append(c)
                nxt = after[1] if len(after) > 1 else None
                for over in overs:
                    for k, (ex, _) in enumerate(EXITS):
                        add('A', over, k, [dict(t, **c, usd10=usd10(t)) for t in one(ln, nxt, over, ex)])
                ok = [i for i, r in enumerate(one_day) if r['t'] >= ln['at'] and r['o'] >= 0.5]
                for i in rng.sample(ok, min(3, len(ok))) if ok else []:
                    for k, (ex, _) in enumerate(EXITS):
                        add('control', None, k, run(one_day, [], 0, STOP, ex, ln['at'], end, entries=[i], tf=tf, hard=args.hard), tk=tk, day=day)
            ln = lines[0]
            c = ctx(ln, 1)
            nxt = lines[1] if len(lines) > 1 else None
            for over in overs:
                for k, (ex, _) in enumerate(EXITS):
                    add('B', over, k, [dict(t, **c, early=ln['at'] < seen) for t in one(ln, nxt, over, ex)])

        print(f"\n{'=' * 30} {tf}-MINUTE CANDLES: {n_all} lines after the stocks' first POP alerts; {len(firsts)} stock-days have one "
              f"({sum(c['nth'] == 1 for c in firsts)} of them the day's first line at all); {n_days_with} stock-days have a line at any time")

        def table(rows, over):
            print(f"  {'':<60}{head}")
            for label, key, want in rows:
                if key == 'none':
                    print(f"  {label}")
                    continue
                print(f"  {label:<60}" + ''.join('   ' + cell([t for t in got.get((key, over if key != 'control' else None, k), []) if want(t)], days) for k in range(len(EXITS))))
        for over in overs:
            print(f"\n1. THE FIRST LINE AGAINST EVERY LINE: a buy stop {over:g}% over the line")
            table((("every line after the first POP (a newer line moves the buy)", 'every', lambda t: True),
                   ("A. the first line after the first POP", 'A', lambda t: True),
                   ("   …it is the day's first line at all", 'A', lambda t: t['nth'] == 1),
                   ("   …the day had drawn a line before the POP", 'A', lambda t: t['nth'] > 1),
                   ("   the control: random minutes after that line", 'control', lambda t: True),
                   ("B. the day's first line, before the POP or not", 'B', lambda t: True),
                   ("   …it came before the POP (the stock known to pop)", 'B', lambda t: t['early'])), over)

        for over in overs:
            a = got.get(('A', over, 0), [])
            if len(a) < 9:
                continue
            print(f"\n2. THE FIRST LINE AFTER THE FIRST POP (A), BY THE STOCK'S VOLUME: a buy stop {over:g}% over the line; thirds of its {len(a)} buys")
            rows = []
            for name, key, fmt in (("the push's biggest candle against the 20 before", 'pvol', lambda x: f"{x:.0f}x"), ("that candle in dollars", 'usd_big', money),
                                   ("dollars traded in the day up to the line", 'usd_day', money), ("the day's shares so far against the whole day before", 'rvol', lambda x: f"{x:.1f}x"),
                                   ("dollars a minute in the 10 minutes before the buy", 'usd10', money)):
                vals = [t[key] for t in a if t[key] is not None]
                if len(vals) < 9:
                    continue
                lo, hi = thirds(vals)
                rows += [(f"{name}:", 'none', lambda t: False),
                         (f"   the lowest third (under {fmt(lo)})", 'A', lambda t, key=key, lo=lo: t[key] is not None and t[key] < lo),
                         (f"   the middle third", 'A', lambda t, key=key, lo=lo, hi=hi: t[key] is not None and lo <= t[key] < hi),
                         (f"   the highest third ({fmt(hi)} and more)", 'A', lambda t, key=key, hi=hi: t[key] is not None and t[key] >= hi)]
            big = {key: thirds([t[key] for t in a if t[key] is not None])[1] for key in ('pvol', 'usd_big', 'usd_day', 'rvol', 'usd10')}
            top = lambda t, key: t[key] is not None and t[key] >= big[key]
            rows += [("several at once:", 'none', lambda t: False),
                     ("   highest third of the push's candle AND the day's dollars", 'A', lambda t: top(t, 'pvol') and top(t, 'usd_day')),
                     ("   …of the day's dollars AND the shares against the day before", 'A', lambda t: top(t, 'usd_day') and top(t, 'rvol')),
                     ("   in no highest third at all", 'A', lambda t: not any(top(t, key) for key in big)),
                     ("the script's purple test (push 10%+, 5x, up 20%+)", 'A', lambda t: t['push'] is not None and t['push'] >= 10 and t['pvol'] is not None and t['pvol'] >= 5 and t['gain'] is not None and t['gain'] >= 20),
                     ("   …not purple", 'A', lambda t: not (t['push'] is not None and t['push'] >= 10 and t['pvol'] is not None and t['pvol'] >= 5 and t['gain'] is not None and t['gain'] >= 20)),
                     ("the buy's hour: 04:00-09:30 New York", 'A', lambda t: t['t'].hour * 60 + t['t'].minute < 570),
                     ("   09:30-16:00", 'A', lambda t: 570 <= t['t'].hour * 60 + t['t'].minute < 960),
                     ("   16:00-20:00 (the script sends no BRK then)", 'A', lambda t: t['t'].hour * 60 + t['t'].minute >= 960)]
            table(rows, over)

        if args.list:
            clock = lambda t: t.astimezone(TASHKENT).strftime('%m-%d %H:%M')
            over = overs[-1]
            a = got.get(('A', over, 0), [])
            if a:
                hi = thirds([t['usd_day'] for t in a])[1]
                print(f"\nA, {over:g}% over the line, +20% / -10%: the buys in the highest third of the day's dollars (times Asia/Tashkent)")
                for t in sorted(a, key=lambda t: t['t']):
                    if t['usd_day'] >= hi:
                        gain = '   ?' if t['gain'] is None else f"{t['gain']:+4.0f}%"
                        print(f"  {t['tk']:<5} line {t['level']:<7.4g} (drawn {clock(t['at'])}, day {gain}, {money(t['usd_day'])} traded, push candle {t['pvol'] or 0:.0f}x) "
                              f"bought {t['E']:<7.4g} at {clock(t['t'])} | {t['how']:<15} {t['pct']:+6.1f}% at {clock(t['out'])}")


if __name__ == '__main__':
    main()
