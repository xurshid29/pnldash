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

Exits that need no line from the future (the operator, the same day, on LOBO: "I meant sold at the candle which
breakout should cross … we buy at the 2.34 … and sell around 2.74 (where will be drown the next white), or is it
impossible?"; the next line's price is the breakout's own high, which is known only once the price has turned):
               the breakout candle's close   sold at the close of the candle the buy filled in
               a target                      a sell limit N% over the buy
               a trailing stop               sold N% under the highest price since the buy (one-minute candles)
             each with the stop standing.

A larger timeframe (`--tfs 10,15,30,60`; the operator, the same day: "what if we increase a tf, and try sell full size at
the candle's close (also, -20% stoploss), or try to sell at the candle's close with our current POP exit rule?"): the
lines, the buy and the breakout candle on each timeframe, cut A only, with
               the candle's close, stop -20%      everything sold at the close of the candle the buy filled in
               the POP's exit, else the close     all at +20%, stop -10% (the helper's exit), and whatever is still held at
                                                  that candle's close is sold there
               the POP's exit alone               +20% / -10% to the day's end, for comparison

`--purple` keeps only the lines whose break the script would mark purple, by what is known when the line appears: the
push 10% or more, its biggest candle 5 times the 20 before it or more, the line 20% or more over the prior close (the
operator: "did we measure the purple BRKs already?"; brk_alert_study.py is the 3-minute alert itself).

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
from bk_tf_study import load, aggregate, ET  # noqa: E402

TASHKENT = datetime.timezone(datetime.timedelta(hours=5))
SLIP = 1.0
P = pinesim.BRK_DEFAULTS


def lines_of(bars, tf):
    """The script's BRK phases on these candles (pinesim.simulate_brk's, kept in step with it) → the lines:
    [{at: the moment the line appears (its candle's close), top: when its high was made, level,
      push: the push's size %, pvol: its biggest candle against the 20 before it, vmax: that candle's volume,
      broke: the candle the price went over it in, off: the moment it went without a break (a close under the basis,
      the wait over, a new day); both None while it stands}]"""
    basis, upper = pinesim.brk_band([b['c'] for b in bars], P['len'], P['mult'])
    span = datetime.timedelta(minutes=tf)
    out, ph, level, top, touch, prev_day = [], 0, None, None, None, None
    frm = quiet = vmax = vrun = None

    def begin(i):
        """The push's first candle: the close before it, the 20 candles' average volume, its own volume."""
        return (bars[i - 1]['c'] if i >= 1 else None, sum(x['v'] for x in bars[i - 20:i]) / 20 if i >= 20 else None, bars[i]['v'], bars[i]['v'])
    for i, b in enumerate(bars):
        if prev_day is not None and b['t'].date() != prev_day:
            if ph == 2:
                out[-1]['off'] = b['t']
            ph = 0
        prev_day = b['t'].date()
        mid, up = basis[i], upper[i]
        if mid is None or up is None:
            continue
        if ph == 2:
            if b['h'] > level:
                out[-1]['broke'] = b['t']
                ph, level, top = (1, b['h'], i) if b['c'] > up else (0, None, None)
                if ph == 1:
                    frm, quiet, vmax, vrun = begin(i)
            elif b['c'] < mid * (1 - P['fail'] / 100) or i - touch >= P['wait']:
                ph = 0
                out[-1]['off'] = b['t'] + span
        elif ph == 1:
            vrun = max(vrun, b['v'])
            if b['h'] > level:
                level, top, vmax = b['h'], i, vrun
            else:
                vw = b.get('vw')
                ref = vw if vw is not None and mid < vw < up else mid
                if b['l'] <= ref * (1 + P['tol'] / 100) or (P['loose'] > 0 and b['l'] <= level * (1 - P['loose'] / 100)):
                    ph, touch = 2, i
                    out.append(dict(at=b['t'] + span, top=bars[top]['t'], level=level, vmax=vmax, broke=None, off=None,
                                    push=(level / frm - 1) * 100 if frm else None, pvol=vmax / quiet if quiet else None))
        elif b['c'] > up:
            ph, level, top = 1, b['h'], i
            frm, quiet, vmax, vrun = begin(i)
    return out


def run(one, lines, over, stop_pct, exit_, start, until, entries=None, tf=10, hard=False):
    """One stock's candles (`one`, one-minute, in order) and its lines → the trades:
    [{E, t (the buy's minute), line (its level), pct, how, out (the sale's minute)}]. A buy is taken from `start` to `until`;
    `entries` (minutes' indexes) in the lines' place buys at those minutes' opens (the control). `hard`: the buy's own
    minute counts against the trade (its low sells at the stop, its high is no target)."""
    out, k = [], 0                                           # k: the next line not yet seen
    level, pos = None, None
    want = set(entries or ())
    kind, arg = (exit_[0], exit_[1] if len(exit_) > 1 else None) if isinstance(exit_, tuple) else (exit_, None)

    def opened(r, i, E, line):
        """The position, and at once what its own minute settles: bought on the way up, the minute's high came after."""
        m = r['t'].hour * 60 + r['t'].minute
        p = dict(E=E, t=r['t'], i=i, line=line, stop=E * (1 - (arg[1] if kind == 'pop' else stop_pct) / 100), hi=max(E, r['h']),
                 close_at=r['t'].replace(second=0, microsecond=0) + datetime.timedelta(minutes=tf - m % tf))
        tp = arg if kind == 'target' else arg[0] if kind == 'pop' else None
        if hard and r['l'] <= p['stop']:
            out.append(dict(E=E, t=r['t'], line=line, pct=(p['stop'] * (1 - SLIP / 100) / E - 1) * 100, how='stop', out=r['t']))
            return None
        if tp is not None and not hard and r['o'] < E and r['h'] >= E * (1 + tp / 100):
            out.append(dict(E=E, t=r['t'], line=line, pct=tp, how='target', out=r['t']))
            return None
        return p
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
            if sold is None and (kind == 'close' or (kind == 'pop' and arg[2])) and r['t'] >= pos['close_at']:
                sold = (r['o'] * (1 - SLIP / 100), 'the rule')
            if sold is None:
                trail = pos['hi'] * (1 - arg / 100) if kind == 'trail' else None
                if r['l'] <= pos['stop'] and (i > pos['i'] or r['c'] <= pos['stop']):
                    sold = (min(pos['stop'], r['o'] if i > pos['i'] else pos['stop']) * (1 - SLIP / 100), 'stop')
                elif kind == 'target' and i > pos['i'] and r['h'] >= pos['E'] * (1 + arg / 100):
                    sold = (max(pos['E'] * (1 + arg / 100), r['o']), 'target')
                elif kind == 'pop' and i > pos['i'] and r['h'] >= pos['E'] * (1 + arg[0] / 100):
                    sold = (max(pos['E'] * (1 + arg[0] / 100), r['o']), 'target')
                elif kind == 'trail' and i > pos['i'] and r['l'] <= trail:
                    sold = (min(trail, r['o']) * (1 - SLIP / 100), 'the rule')          # under the high as the minute before left it
                elif kind == 'trail' and r['c'] <= max(pos['hi'], r['h']) * (1 - arg / 100):
                    sold = (r['c'] * (1 - SLIP / 100), 'the rule')                      # a new high and the fall from it inside one minute
                elif exit_ == 'limit' and pos.get('limit') is not None and i > pos['i'] and r['h'] >= pos['limit']:
                    sold = (max(pos['limit'], r['o']), 'the next line')
                elif exit_ == 'high' and pos.get('hind') and i > pos['i'] and r['t'] >= pos['hind']['top'] and r['h'] >= pos['hind']['level'] * 0.99999:
                    sold = (min(max(pos['hind']['level'], r['l']), r['h']), 'the next line')
            if sold is not None:
                out.append(dict(E=pos['E'], t=pos['t'], line=pos['line'], pct=(sold[0] / pos['E'] - 1) * 100, how=sold[1], out=r['t']))
                pos = None
            else:
                pos['hi'] = max(pos['hi'], r['h'])
        if fresh:
            level = fresh[-1]['level']
        if pos is None and start <= r['t'] < until:
            if entries is not None:
                if i in want:
                    pos = opened(r, i, r['o'], None)
            elif level is not None and r['h'] >= level * (1 + over / 100):
                pos = opened(r, i, max(level * (1 + over / 100), r['o']), level)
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
    ap.add_argument('--purple', action='store_true', help='only the lines whose break the script would mark purple')
    ap.add_argument('--tfs', help='several timeframes side by side, e.g. 10,15,30,60: the breakout candle\'s close as the exit')
    args = ap.parse_args()

    first_pop = {}
    for tk, ts, _tf, weak, _price in csv.reader(open(args.pops)):
        t = datetime.datetime.fromtimestamp(int(ts), ET)                 # the New York day: the files' and the candles' own
        if weak != 'true' or t.date() >= datetime.date(2026, 12, 2):
            key = (tk, t.date())
            first_pop[key] = min(t, first_pop.get(key, t))
    data = load(args.candles)
    own = {(os.path.basename(f)[:-5], datetime.date.fromisoformat(os.path.basename(os.path.dirname(f)))) for f in glob.glob(os.path.join(args.candles, '*', '*.json'))}
    data = {k: v for k, v in data.items() if k in own}
    regular = bk.regular_closes(args.candles)
    days = sorted({d for _, d in data})
    rng = random.Random(7)

    def strong(ln, pc):
        return (ln['push'] is not None and ln['push'] >= 10 and ln['pvol'] is not None and ln['pvol'] >= 5
                and pc is not None and (ln['level'] / pc - 1) * 100 >= 20)
    kept = lambda lines, pc: [ln for ln in lines if strong(ln, pc)] if args.purple else lines

    if args.tfs:
        WIDE = ((('close',), f'the candle\'s close, stop -{args.stop:g}%'), (('pop', (20.0, 10.0, True)), 'the POP\'s exit (+20% / -10%), else the close'),
                (('pop', (20.0, 10.0, False)), 'the POP\'s exit alone, to the day\'s end'))
        print(f"{len(data)} stock-days (their own day's files), {days[0]} → {days[-1]}; the day's own {'PURPLE ' if args.purple else ''}lines after the stock's first POP alert; a buy {args.over:g}% over the newest line; "
              f"$300 a trade, net after commissions")
        for tf in [int(x) for x in args.tfs.split(',')]:
            res = {(ex, c): [] for ex, _ in WIDE for c in 'LR'}
            n = 0
            pick_rng = random.Random(7)
            for (tk, day), rows in data.items():
                if (tk, day) not in first_pop:
                    continue
                one_day = [r for r in rows if r['t'].date() == day]
                if not one_day:
                    continue
                pc = sh.prev_close(regular, tk, day, one_day)
                seen = first_pop[(tk, day)]
                end = one_day[-1]['t'] + datetime.timedelta(minutes=1)
                own_lines = kept([ln for ln in lines_of(pinesim.with_session_vwap(aggregate(rows, tf)), tf) if ln['at'] >= seen and ln['at'].date() == day], pc)
                n += len(own_lines)
                ok = [i for i, r in enumerate(one_day) if r['t'] >= seen and r['o'] >= 0.5]
                picks = pick_rng.sample(ok, min(5, len(ok))) if ok else []
                for ex, _ in WIDE:
                    for c, kw in (('L', {}), ('R', dict(entries=picks))):
                        res[(ex, c)] += [dict(t, tk=tk, day=day, gain=None if pc is None else (t['E'] / pc - 1) * 100)
                                         for t in run(one_day, own_lines, args.over, args.stop, ex, seen, end, tf=tf, **kw)]
            print(f"\n{tf}-MINUTE CANDLES: {n} lines")
            print(f"  {'':<48}{'trades':>6} {'win':>5} {'avg':>7} {'net':>7} {'no best 2':>9} {'days +':>6}   {'target':>6} {'close':>6} {'stop':>5} {'open':>5}   {'a trade':>8} {'random':>8}   {'top movers':>18}   by day")
            for ex, words in WIDE:
                trs, rnd = res[(ex, 'L')], res[(ex, 'R')]
                if not trs:
                    print(f"  {words:<48}{0:>6}")
                    continue
                net = [3 * t['pct'] - ls.fees(dict(E=t['E'], pct=t['pct'], how='stop' if t['how'] == 'stop' else 'take-profit', quarter=False), 300, ls.fixed) for t in trs]
                rnet = [3 * t['pct'] - ls.fees(dict(E=t['E'], pct=t['pct'], how='stop' if t['how'] == 'stop' else 'take-profit', quarter=False), 300, ls.fixed) for t in rnd]
                per = [sum(x for x, t in zip(net, trs) if t['day'] == d) for d in days]
                cnt = collections.Counter(t['how'] for t in trs)
                top = [x for x, t in zip(net, trs) if t['gain'] is not None and t['gain'] >= 100]
                print(f"  {words:<48}{len(trs):>6} {100 * sum(x > 0 for x in net) / len(net):>4.0f}% {statistics.fmean(t['pct'] for t in trs):>+6.1f}% {sum(net):>+6.0f}$ {sum(sorted(net, reverse=True)[2:]):>+8.0f}$ "
                      f"{sum(x > 0 for x in per):>4}/{len(days)}   {cnt['target']:>6} {cnt['the rule']:>6} {cnt['stop']:>5} {cnt['open at the end']:>5}   "
                      f"{statistics.fmean(net):>+7.2f}$ {statistics.fmean(rnet) if rnet else 0:>+7.2f}$   {f'{len(top)} buys {sum(top):+.0f}$':>18}   " + ' / '.join(f'{x:+.0f}' for x in per))
        return

    EXITS = (('appears', 'sold when the next line appears'), ('limit', 'a sell limit at the next line'), ('high', 'at the next line\'s high (hindsight)'))
    DOABLE = ((('close',), 'at the breakout candle\'s close'), (('target', 5.0), 'a target +5%'), (('target', 10.0), 'a target +10%'),
              (('target', 15.0), 'a target +15%'), (('target', 20.0), 'a target +20%'), (('target', 30.0), 'a target +30%'),
              (('trail', 5.0), 'trailing 5% under the high'), (('trail', 8.0), 'trailing 8% under the high'), (('trail', 12.0), 'trailing 12% under the high'))
    got = {(cut, ex): [] for cut in 'ABC' for ex, _ in EXITS}
    got.update({('D', ex): [] for ex, _ in DOABLE})
    got.update({('E', ex): [] for ex, _ in DOABLE})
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
        own_lines = kept([ln for ln in lines if ln['at'] >= seen and ln['at'].date() == day], pc)
        lines = kept(lines, pc)
        n_lines['A'] += len(own_lines)
        n_lines['B'] += len(lines)
        tag = lambda trs: [dict(t, tk=tk, day=day, gain=None if pc is None else (t['E'] / pc - 1) * 100) for t in trs]
        ok = [i for i, r in enumerate(one_day) if r['t'] >= seen and r['o'] >= 0.5]
        picks = rng.sample(ok, min(5, len(ok))) if ok else []
        for ex, _ in EXITS:
            got[('A', ex)] += tag(run(one_day, own_lines, args.over, args.stop, ex, seen, end, tf=args.tf))
            # B: both days' candles and lines, the order resting overnight; only the buys of the file's own day are counted
            got[('B', ex)] += [t for t in tag(run(rows, lines, args.over, args.stop, ex, rows[0]['t'], end)) if t['t'].date() == day]
            got[('C', ex)] += tag(run(one_day, own_lines, args.over, args.stop, ex, seen, end, entries=picks))
        for ex, _ in DOABLE:
            got[('D', ex)] += tag(run(one_day, own_lines, args.over, args.stop, ex, seen, end, tf=args.tf))
            got[('E', ex)] += tag(run(one_day, own_lines, args.over, args.stop, ex, seen, end, entries=picks, tf=args.tf))

    net_of = lambda t: 3 * t['pct'] - ls.fees(dict(E=t['E'], pct=t['pct'], how='take-profit' if t['how'] in ('the next line', 'the rule', 'target') else t['how'], quarter=False), 300, ls.fixed)

    def cell(trs):
        if not trs:
            return 'none'
        net = [net_of(t) for t in trs]
        per = [sum(x for x, t in zip(net, trs) if t['day'] == d) for d in days]
        cnt = collections.Counter(t['how'] for t in trs)
        return (f"{len(trs):>5} {100 * sum(x > 0 for x in net) / len(net):>4.0f}% {statistics.fmean(t['pct'] for t in trs):>+6.1f}% {sum(net):>+7.0f}$ {sum(sorted(net, reverse=True)[2:]):>+7.0f}$ "
                f"{sum(x > 0 for x in per)}/{len(days)}   {cnt['the next line'] + cnt['the rule'] + cnt['target']:>4} {cnt['stop']:>4} {cnt['open at the end']:>4}   " + ' / '.join(f'{x:+.0f}' for x in per))

    head = f"  {'':<46}{'trades':>5} {'win':>5} {'avg':>7} {'net':>8} {'no best 2':>8} {'days+':>4}   {'line':>4} {'stop':>4} {'open':>4}   " + ' / '.join(f'{d:%m-%d}' for d in days)
    movers = (('every buy', lambda t: True), ('up under 20% on the day at the buy', lambda t: t['gain'] is not None and t['gain'] < 20),
              ('up 20% to 50%', lambda t: t['gain'] is not None and 20 <= t['gain'] < 50), ('up 50% to 100%', lambda t: t['gain'] is not None and 50 <= t['gain'] < 100),
              ('up 100% and more (top movers)', lambda t: t['gain'] is not None and t['gain'] >= 100))
    print(f"{len(data)} stock-days (their own day's files), {days[0]} → {days[-1]}; the {'PURPLE ' if args.purple else ''}lines on {args.tf}-minute candles; a buy {args.over:g}% over the newest line, "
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
    print(f"\nD. EXITS THAT NEED NO LINE FROM THE FUTURE, on the day's own lines (A), the stop -{args.stop:g}% standing; under each, the control (random minutes, the same exit)")
    print(head)
    for ex, words in DOABLE:
        print(f"  {words:<46}{cell(got[('D', ex)])}")
        print(f"  {'  …top movers (up 100%+ at the buy)':<46}{cell([t for t in got[('D', ex)] if t['gain'] is not None and t['gain'] >= 100])}")
        print(f"  {'  …the control':<46}{cell(got[('E', ex)])}")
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
