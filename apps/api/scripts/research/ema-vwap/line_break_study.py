"""The breakout level lines on 10-minute candles: bought 3% over a line, sold at the next line, stop -20%.

The operator, 2026-12-06, with 10-minute charts of EVRL and SRTM and script v59's white lines on them (the first push's
high while its pullback waits for the break): "Can we measure with 10min timeframe, that buy +3% from these lines
(filling can take a longer time) and sell at the next such line, also -20% stoploss?", then "with top movers if possible".

The lines are the script's own (section 11, its timeframe set to the chart's): on `--tf`-minute candles built from the
helper's one-minute candles, with the band (20, 2, an EMA basis), a candle closes over the upper band (the push; its
high rises with every new high), and when a later candle comes down to the basis (or the session VWAP between the two,
or 5% off the high) a line appears at the push's high. It appears at that candle's close: the high it marks is already
behind.

  the buy    a buy stop `--over` % over the newest line, resting from the moment the line appears; a newer line moves
             it. It fills at the trigger, or at the open of a minute that opens over it.
  the stop   `--stop` % under the buy; it sells 1% under its price.
  the sale   "at the next such line", three readings:
               when it appears      the first line that appears after the buy: sold at the next minute's open (1% slippage).
                                    What can be done: the line is drawn after its high.
               a limit at it        a sell limit at that line's level from the moment it appears; it fills only if the
                                    price comes back up to it.
               its high (hindsight) sold at the line's level when that high was made: what the chart shows, and nobody
                                    can do, because the line was not there yet.
             After a sale that same line is the next buy's level.

Two sets of lines:
  A. the day's own   lines that appear after the stock's first real POP alert of the day (`--pops`), the order good to
                     the end of that day (20:00 New York). No hindsight in the choice of stock.
  B. carried over    the lines of the trading day before too (each file holds it), the order resting overnight, a buy
                     at any time of the day: the operator's two examples. The stocks are in the files because they
                     popped THAT day, so a line carried into it is carried into a day known to move: read B as the
                     charts' own picture, not as a result.

"A top mover" = the buy's price against the prior regular close.
A control for A: the same stocks bought at random minutes after their first POP alert, sold the same way.
$300 a trade, net after floor_study.py's commission estimate. Their own day's files only.

Usage: python3 -I -B line_break_study.py <the helper's candles folder> --pops <real_pops.csv> [--tf 10] [--over 3] [--stop 20] [--list]
"""
import argparse
import collections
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
from bk_tf_study import load, aggregate, TZ  # noqa: E402

TASHKENT = datetime.timezone(datetime.timedelta(hours=5))
SLIP = 1.0
P = pinesim.BRK_DEFAULTS


def lines_of(bars, tf):
    """The script's BRK phases on these candles (pinesim.simulate_brk's, kept in step with it) → the lines:
    [{at: the moment the line appears (its candle's close), top: when its high was made, level}]"""
    basis, upper = pinesim.brk_band([b['c'] for b in bars], P['len'], P['mult'])
    span = datetime.timedelta(minutes=tf)
    out, ph, level, top, touch, prev_day = [], 0, None, None, None, None
    for i, b in enumerate(bars):
        if prev_day is not None and b['t'].date() != prev_day:
            ph = 0
        prev_day = b['t'].date()
        mid, up = basis[i], upper[i]
        if mid is None or up is None:
            continue
        if ph == 2:
            if b['h'] > level:
                ph, level, top = (1, b['h'], i) if b['c'] > up else (0, None, None)
            elif b['c'] < mid * (1 - P['fail'] / 100) or i - touch >= P['wait']:
                ph = 0
        elif ph == 1:
            if b['h'] > level:
                level, top = b['h'], i
            else:
                vw = b.get('vw')
                ref = vw if vw is not None and mid < vw < up else mid
                if b['l'] <= ref * (1 + P['tol'] / 100) or (P['loose'] > 0 and b['l'] <= level * (1 - P['loose'] / 100)):
                    ph, touch = 2, i
                    out.append(dict(at=b['t'] + span, top=bars[top]['t'], level=level))
        elif b['c'] > up:
            ph, level, top = 1, b['h'], i
    return out


def run(one, lines, over, stop_pct, exit_, start, until, entries=None):
    """One stock's candles (`one`, one-minute, in order) and its lines → the trades:
    [{E, t (the buy's minute), line (its level), pct, how, out (the sale's minute)}]. A buy is taken from `start` to `until`;
    `entries` (minutes' indexes) in the lines' place buys at those minutes' opens (the control)."""
    out, k = [], 0                                           # k: the next line not yet seen
    level, pos = None, None
    want = set(entries or ())
    for i, r in enumerate(one):
        fresh = []
        while k < len(lines) and lines[k]['at'] <= r['t']:
            fresh.append(lines[k])
            k += 1
        if pos is not None:
            sold = None
            if fresh:
                if exit_ == 'appears':
                    sold = (r['o'] * (1 - SLIP / 100), 'the next line')
                elif exit_ == 'limit' and pos.get('limit') is None:
                    pos['limit'] = fresh[0]['level']
            if sold is None and exit_ == 'high' and pos.get('hind') is None:
                pos['hind'] = next((ln for ln in lines if ln['at'] > pos['t']), False)      # the first line to appear after the buy, known ahead
            if sold is None:
                if r['l'] <= pos['stop'] and (i > pos['i'] or r['c'] <= pos['stop']):
                    sold = (min(pos['stop'], r['o'] if i > pos['i'] else pos['stop']) * (1 - SLIP / 100), 'stop')
                elif exit_ == 'limit' and pos.get('limit') is not None and i > pos['i'] and r['h'] >= pos['limit']:
                    sold = (max(pos['limit'], r['o']), 'the next line')
                elif exit_ == 'high' and pos.get('hind') and i > pos['i'] and r['t'] >= pos['hind']['top'] and r['h'] >= pos['hind']['level'] * 0.99999:
                    sold = (min(max(pos['hind']['level'], r['l']), r['h']), 'the next line')
            if sold is not None:
                out.append(dict(E=pos['E'], t=pos['t'], line=pos['line'], pct=(sold[0] / pos['E'] - 1) * 100, how=sold[1], out=r['t']))
                pos = None
        if fresh:
            level = fresh[-1]['level']
        if pos is None and start <= r['t'] < until:
            if entries is not None:
                if i in want:
                    pos = dict(E=r['o'], t=r['t'], i=i, line=None, stop=r['o'] * (1 - stop_pct / 100))
            elif level is not None and r['h'] >= level * (1 + over / 100):
                E = max(level * (1 + over / 100), r['o'])
                pos = dict(E=E, t=r['t'], i=i, line=level, stop=E * (1 - stop_pct / 100))
                level = None
    if pos is not None:
        out.append(dict(E=pos['E'], t=pos['t'], line=pos['line'], pct=(one[-1]['c'] / pos['E'] - 1) * 100, how='open at the end', out=one[-1]['t']))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('candles')
    ap.add_argument('--pops', required=True)
    ap.add_argument('--tf', type=int, default=10)
    ap.add_argument('--over', type=float, default=3.0)
    ap.add_argument('--stop', type=float, default=20.0)
    ap.add_argument('--list', action='store_true')
    args = ap.parse_args()

    first_pop = {}
    for tk, ts, _tf, weak, _price in csv.reader(open(args.pops)):
        t = datetime.datetime.fromtimestamp(int(ts), TZ)
        if weak != 'true' or t.date() >= datetime.date(2026, 12, 2):
            key = (tk, t.date())
            first_pop[key] = min(t, first_pop.get(key, t))
    data = load(args.candles)
    own = {(os.path.basename(f)[:-5], datetime.date.fromisoformat(os.path.basename(os.path.dirname(f)))) for f in glob.glob(os.path.join(args.candles, '*', '*.json'))}
    data = {k: v for k, v in data.items() if k in own}
    regular = bk.regular_closes(args.candles)
    days = sorted({d for _, d in data})
    rng = random.Random(7)

    EXITS = (('appears', 'sold when the next line appears'), ('limit', 'a sell limit at the next line'), ('high', 'at the next line\'s high (hindsight)'))
    got = {(cut, ex): [] for cut in 'ABC' for ex, _ in EXITS}
    n_lines = collections.Counter()
    for (tk, day), rows in data.items():
        if (tk, day) not in first_pop:
            continue
        one_day = [r for r in rows if r['t'].date() == day]
        if not one_day:
            continue
        pc = sh.prev_close(regular, tk, day, one_day)
        lines = lines_of(pinesim.with_session_vwap(aggregate(rows, args.tf)), args.tf)
        seen = first_pop[(tk, day)]
        end = one_day[-1]['t'] + datetime.timedelta(minutes=1)
        own_lines = [ln for ln in lines if ln['at'] >= seen and ln['at'].date() == day]
        n_lines['A'] += len(own_lines)
        n_lines['B'] += len(lines)
        tag = lambda trs: [dict(t, tk=tk, day=day, gain=None if pc is None else (t['E'] / pc - 1) * 100) for t in trs]
        ok = [i for i, r in enumerate(one_day) if r['t'] >= seen and r['o'] >= 0.5]
        picks = rng.sample(ok, min(5, len(ok))) if ok else []
        for ex, _ in EXITS:
            got[('A', ex)] += tag(run(one_day, own_lines, args.over, args.stop, ex, seen, end))
            # B: both days' candles and lines, the order resting overnight; only the buys of the file's own day are counted
            got[('B', ex)] += [t for t in tag(run(rows, lines, args.over, args.stop, ex, rows[0]['t'], end)) if t['t'].date() == day]
            got[('C', ex)] += tag(run(one_day, own_lines, args.over, args.stop, ex, seen, end, entries=picks))

    net_of = lambda t: 3 * t['pct'] - ls.fees(dict(E=t['E'], pct=t['pct'], how='take-profit' if t['how'] == 'the next line' else t['how'], quarter=False), 300, ls.fixed)

    def cell(trs):
        if not trs:
            return 'none'
        net = [net_of(t) for t in trs]
        per = [sum(x for x, t in zip(net, trs) if t['day'] == d) for d in days]
        cnt = collections.Counter(t['how'] for t in trs)
        return (f"{len(trs):>5} {100 * sum(x > 0 for x in net) / len(net):>4.0f}% {statistics.fmean(t['pct'] for t in trs):>+6.1f}% {sum(net):>+7.0f}$ {sum(sorted(net, reverse=True)[2:]):>+7.0f}$ "
                f"{sum(x > 0 for x in per)}/{len(days)}   {cnt['the next line']:>4} {cnt['stop']:>4} {cnt['open at the end']:>4}   " + ' / '.join(f'{x:+.0f}' for x in per))

    head = f"  {'':<46}{'trades':>5} {'win':>5} {'avg':>7} {'net':>8} {'no best 2':>8} {'days+':>4}   {'line':>4} {'stop':>4} {'open':>4}   " + ' / '.join(f'{d:%m-%d}' for d in days)
    movers = (('every buy', lambda t: True), ('up under 20% on the day at the buy', lambda t: t['gain'] is not None and t['gain'] < 20),
              ('up 20% to 50%', lambda t: t['gain'] is not None and 20 <= t['gain'] < 50), ('up 50% to 100%', lambda t: t['gain'] is not None and 50 <= t['gain'] < 100),
              ('up 100% and more (top movers)', lambda t: t['gain'] is not None and t['gain'] >= 100))
    print(f"{len(data)} stock-days (their own day's files), {days[0]} → {days[-1]}; the lines on {args.tf}-minute candles; a buy {args.over:g}% over the newest line, "
          f"stop -{args.stop:g}%; $300 a trade, net after commissions")
    for cut, title in (('A', f"A. THE DAY'S OWN LINES, after the stock's first POP alert ({n_lines['A']} lines), the order good to the day's end"),
                       ('B', f"B. YESTERDAY'S LINES CARRIED OVER TOO ({n_lines['B']} lines in the files; the stocks are known to pop that day: the charts' picture, not a result)")):
        for ex, words in EXITS:
            print(f"\n{title}: {words}")
            print(head)
            for label, want in movers:
                print(f"  {label:<46}{cell([t for t in got[(cut, ex)] if want(t)])}")
    print("\nCONTROL for A: the same stocks bought at 5 random minutes each after their first POP alert, sold the same way")
    print(head)
    for ex, words in EXITS[:2]:
        print(f"  {words:<46}{cell(got[('C', ex)])}")
    a = got[('A', 'appears')]
    c = got[('C', 'appears')]
    if a and c:
        print(f"\n  a trade, sold when the next line appears: the lines' buys {statistics.fmean(net_of(t) for t in a):+.2f}$, the random minutes {statistics.fmean(net_of(t) for t in c):+.2f}$")
    held = [(t['out'] - t['t']).total_seconds() / 60 for t in a]
    if held:
        print(f"  how long a trade of A lasts: median {statistics.median(held):.0f} minutes; the buy came a median "
              f"{statistics.median((t['E'] / t['line'] - 1) * 100 for t in a):.1f}% over its line")

    if args.list:
        fmt = lambda t: t.astimezone(TASHKENT).strftime('%m-%d %H:%M')
        for cut in 'AB':
            print(f"\n{cut}: the buys, sold when the next line appears (times Asia/Tashkent)")
            for t in sorted(got[(cut, 'appears')], key=lambda t: t['t']):
                gain = '   ?' if t['gain'] is None else f"{t['gain']:+4.0f}%"
                print(f"  {t['tk']:<5} line {t['line']:<7.4g} bought {t['E']:<7.4g} at {fmt(t['t'])} (day {gain}) | {t['how']:<15} {t['pct']:+6.1f}% at {fmt(t['out'])}")


if __name__ == '__main__':
    main()
