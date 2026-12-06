"""The BRK alert as script v59 sends it: what buying its alerts would have done.

The operator, 2026-12-06, with v59 pasted: "measure this new breakout with new rules". The alerts here are the script's
own (pinesim.simulate_brk, the replica of section 11, on 3-minute candles built from the helper's saved one-minute
candles): a close over the Bollinger upper band (20, 2, an EMA basis), a pullback to the basis (or the session VWAP
between the two, or 5% off the push's high), then a trade over the push's high. An alert is announced when it is not
weak (the first push 10% or more, its biggest candle 5 times the 20 candles before it or more, the level 20% or more
over the prior close) and is one of the ticker's first three of the day (the server's cap); the gray ones are measured
beside it.

Each announced alert is bought two ways and sold three ways:

  at the level        a buy stop resting at the push's high, limit 1% over it (it fills as the alert fires)
  a minute later      the open of the one-minute candle after the one that broke the level: a person who sees the
                      alert and then buys

  +20% / -10%         the helper's plan
  +10% / -10%
  kept over the band  the plan, but at +20% the shares are kept while that price is over the band's upper line (the stop
                      then at +10%) and sold at the first 3-minute close under it: the exit the helper has for POPs
                      since 12-06 (band_break_study.play_run)

  the candle's close  (the operator, 12-06: "what if we increase a tf, and try sell full size at the candle's close (also,
                      -20% stoploss), or try to sell at the candle's close with our current POP exit rule?", then "I meant
                      only purple BRK alerts, not those white lines") everything sold at the close of the alert's own
                      candle, the stop -20% until then; and the plan's +20% / -10% with whatever is left sold at that close.
                      `--tf N` runs the whole alert on N-minute candles (the script's "BRK: its candles' timeframe").

One trade a stock at a time; $300 a trade, net after floor_study.py's commission estimate; a stop sells 1% under its
price. Only alerts after the stock's first real POP alert of the day are counted (`--pops`: a stock's candles were saved
because it popped, so an earlier break is seen with hindsight), and only the stock-days whose file is in that day's own
folder. `--pess` counts the low of the buy's own minute as after the buy.

Usage: python3 -I -B brk_alert_study.py <the helper's candles folder> --pops <real_pops.csv> [--tf 3] [--pess] [--list]
"""
import argparse
import collections
import csv
import datetime
import glob
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import band_break_study as bb  # noqa: E402
import bk_close_study as bk  # noqa: E402
import live_start_study as ls  # noqa: E402
import pinesim  # noqa: E402
import session_high_study as sh  # noqa: E402
from bk_tf_study import load, aggregate, TZ  # noqa: E402

TASHKENT = datetime.timezone(datetime.timedelta(hours=5))
CAP = 3                                     # TV_SETUP.br_cap


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('candles')
    ap.add_argument('--pops', required=True)
    ap.add_argument('--pess', action='store_true')
    ap.add_argument('--list', action='store_true')
    ap.add_argument('--tf', type=int, default=3, help="the alert's candles, minutes")
    args = ap.parse_args()
    bb.PESS = args.pess
    span = datetime.timedelta(minutes=args.tf)

    first_pop = {}
    for tk, ts, _tf, weak, _price in csv.reader(open(args.pops)):
        t = datetime.datetime.fromtimestamp(int(ts), TZ)
        if weak != 'true' or t.date() >= datetime.date(2026, 12, 2):       # before 12-02 only a yellow POP's stock was saved
            key = (tk, t.date())
            first_pop[key] = min(t, first_pop.get(key, t))

    data = load(args.candles)
    own = {(os.path.basename(f)[:-5], datetime.date.fromisoformat(os.path.basename(os.path.dirname(f)))) for f in glob.glob(os.path.join(args.candles, '*', '*.json'))}
    data = {k: v for k, v in data.items() if k in own}
    regular = bk.regular_closes(args.candles)
    days = sorted({d for _, d in data})

    def alerts_of(params):
        """Every BRK the script would send after the stock's first POP alert → [{…the alert, tk, day, one, bars3, basis, upper, said}]
        (`said`: announced = not weak and within the day's cap)."""
        out = []
        for (tk, day), rows in data.items():
            one = [r for r in rows if r['t'].date() == day]
            if not one or (tk, day) not in first_pop:
                continue
            bars = aggregate(rows, args.tf)
            pc = sh.prev_close(regular, tk, day, one)
            basis, upper = bb.band(bars)
            for x in pinesim.simulate_brk(pinesim.with_session_vwap(bars), params, lambda d, day=day, pc=pc: pc if d == day else None):
                if x['t'].date() != day or x['top'] < 0.5:
                    continue
                out.append(dict(x, tk=tk, day=day, one=one, bars3=bars, basis=basis, upper=upper, seen=first_pop[(tk, day)],   # `bars` is the alert's own: the pullback's candles
                                said=not x['weak'] and x['brk_n'] <= CAP))
        return out

    def at_level(a):
        """A buy stop at the level, limit 1% over it, inside the alert's candle → (j, E) or None."""
        for k, r in enumerate(a['one']):
            if r['t'] < a['t']:
                continue
            if r['t'] >= a['t'] + span:
                return None
            if r['h'] > a['top']:
                E = max(a['top'], r['o'])
                return (k, E) if E <= a['top'] * 1.01 else None
        return None

    def minute_later(a):
        """The open of the one-minute candle after the one that broke the level → (j, E) or None."""
        for k, r in enumerate(a['one']):
            if r['t'] < a['t']:
                continue
            if r['t'] >= a['t'] + span:
                return None
            if r['h'] > a['top']:
                return (k + 1, a['one'][k + 1]['o']) if k + 1 < len(a['one']) else None
        return None

    def play_close(a, j, E, sl, tp):
        """Sold at the close of the alert's candle (the candle the buy is in, when the buy came after it), the stop and
        the target (None = none) standing until then. → (pct, how, k)"""
        one = a['one']
        stop, target = E * (1 - sl / 100), None if tp is None else E * (1 + tp / 100)
        end = a['t'] + span
        if one[j]['t'] >= end:
            m = one[j]['t'].hour * 60 + one[j]['t'].minute
            end = one[j]['t'].replace(second=0, microsecond=0) + datetime.timedelta(minutes=args.tf - m % args.tf)
        for k in range(j, len(one)):
            r, o = one[k], one[k]['o']
            if k > j and r['t'] >= end:
                return (o * (1 - bb.SLIP / 100) / E - 1) * 100, 'the candle\'s close', k
            if r['l'] <= stop and (k > j or bb.PESS or r['c'] <= stop):
                return (min(stop, o if k > j else stop) * (1 - bb.SLIP / 100) / E - 1) * 100, 'stop', k
            if target is not None and r['h'] >= target:
                return (max(target, o if k > j else target) / E - 1) * 100, 'take-profit', k
        return (one[-1]['c'] / E - 1) * 100, 'open at the end', len(one) - 1

    EXITS = (('+20% / -10%', lambda a, j, E: bb.play(a['one'], j, E, E * 0.9, E * 1.2)),
             ('the candle\'s close, stop -20%', lambda a, j, E: play_close(a, j, E, 20.0, None)),
             ('+20% / -10%, else the candle\'s close', lambda a, j, E: play_close(a, j, E, 10.0, 20.0)),
             ('+10% / -10%', lambda a, j, E: bb.play(a['one'], j, E, E * 0.9, E * 1.1)),
             ('kept over the band', lambda a, j, E: bb.play_run(a['one'], j, E, a['bars3'], a['basis'], a['upper'], 'band', 10)))

    def trades(alerts, buy, exit_, per_day=None):
        got = []
        for a in alerts:
            f = buy(a)
            if f is not None and a['one'][f[0]]['t'] >= a['seen']:
                got.append((a['one'][f[0]]['t'], a, f))
        out, busy, n = [], {}, collections.Counter()
        for when, a, (j, E) in sorted(got, key=lambda x: x[0]):
            key = (a['tk'], a['day'])
            if (key in busy and when <= busy[key]) or (per_day and n[a['day']] >= per_day):
                continue
            n[a['day']] += 1
            pct, how, k = exit_(a, j, E)
            busy[key] = a['one'][k]['t']
            out.append(dict(a, j=j, E=E, pct=pct, how=how, k=k))
        return out

    def net_of(t):
        return 3 * t['pct'] - ls.fees(dict(E=t['E'], pct=t['pct'], how=t['how'], quarter=False), 300, ls.fixed)

    def cell(trs):
        if not trs:
            return f"{'none':<44}"
        net = [net_of(t) for t in trs]
        per = [sum(x for x, t in zip(net, trs) if t['day'] == d) for d in days]
        return (f"{len(trs):>4} {100 * sum(x > 0 for x in net) / len(net):>3.0f}% {statistics.fmean(t['pct'] for t in trs):>+5.1f}% {sum(net):>+6.0f}$ "
                f"{sum(sorted(net, reverse=True)[2:]):>+6.0f}$ {sum(x > 0 for x in per)}/{len(days)}  ({' / '.join(f'{x:+.0f}' for x in per)})")

    def table(title, groups, buy, per_day=None):
        print(f"\n{title}")
        print(f"  {'':<46}{'alerts':>6} {'a day':>6}   " + '   '.join(f"{name + ': trades, win, avg, net, no best 2, days +':<72}" for name, _ in EXITS))
        for label, alerts in groups:
            print(f"  {label:<46}{len(alerts):>6} {len(alerts) / len(days):>6.1f}   " + '   '.join(f"{cell(trades(alerts, buy, fn, per_day)):<72}" for _, fn in EXITS))

    built = alerts_of({})
    long_base = alerts_of(dict(base_min=10))
    said = [a for a in built if a['said']]
    groups = [('announced (not weak, the first 3 a stock)', said),
              ('…not weak, past the cap (quiet)', [a for a in built if not a['weak'] and not a['said']]),
              ('weak: the gray marks (quiet)', [a for a in built if a['weak']]),
              ('every break (no test at all)', built),
              ('announced, with "pullback 10 candles+" set', [a for a in long_base if a['said']])]
    per = collections.Counter(a['day'] for a in said)
    print(f"{len(data)} stock-days (their own day's files), {days[0]} → {days[-1]}; script v59's BRK on {args.tf}-minute candles, counted after the stock's first POP alert; "
          f"$300 a trade, net after commissions{'; the buy minute\'s low counted' if args.pess else ''}")
    print(f"announced: {len(said)} alerts on {len({(a['tk'], a['day']) for a in said})} stock-days ({', '.join(f'{d:%m-%d} {per[d]}' for d in days)})")
    table('BOUGHT AT THE LEVEL (a buy stop resting at the push\'s high: it fills as the alert fires)', groups, at_level)
    table('BOUGHT A MINUTE LATER (the next one-minute candle\'s open: a person who sees the alert, then buys)', groups, minute_later)
    table('ONLY THE FIRST 5 BUYS OF A DAY, at the level (the plan\'s size)', groups[:1] + groups[-1:], at_level, per_day=5)

    # What the announced ones look like, and which readings go with the good ones (at the level, the plan's exit)
    plan = EXITS[0][1]
    print('\nTHE ANNOUNCED ALERTS BY THEIR OWN READINGS (at the level, +20% / -10%)')
    print(f"  {'':<46}{'alerts':>6}   trades, win, avg, net, no best 2, days +")
    has = lambda key, lo, hi: (lambda a: a[key] is not None and lo <= a[key] < hi)
    INF = float('inf')
    for label, want in (('the push 10% to 20%', has('push_pct', 10, 20)), ('…20% to 40%', has('push_pct', 20, 40)), ('…40% and more', has('push_pct', 40, INF)),
                        ('its volume 5x to 20x', has('pvol', 5, 20)), ('…20x to 100x', has('pvol', 20, 100)), ('…100x and more', has('pvol', 100, INF)),
                        ('up 20% to 50% on the day', has('gain_pct', 20, 50)), ('…50% to 100%', has('gain_pct', 50, 100)), ('…100% and more', has('gain_pct', 100, INF)),
                        ('the pullback 1 to 3 candles', has('bars', 0, 4)), ('…4 to 9', has('bars', 4, 10)), ('…10 to 19', has('bars', 10, 20)), ('…20 and more', has('bars', 20, INF)),
                        ('back to the basis', lambda a: a['off'] == 'basis'), ('back to the VWAP', lambda a: a['off'] == 'vwap'), ('a 5% fall short of both', lambda a: a['off'] == 'part'),
                        ('the first of the stock that day', has('brk_n', 1, 2)), ('the second or third', has('brk_n', 2, 4)),
                        ('04:00–09:30 New York', lambda a: a['t'].hour * 60 + a['t'].minute < 570), ('09:30–16:00 New York', lambda a: a['t'].hour * 60 + a['t'].minute >= 570)):
        some = [a for a in said if want(a)]
        print(f"  {label:<46}{len(some):>6}   {cell(trades(some, at_level, plan))}")

    if args.list:
        fmt = lambda t: t.astimezone(TASHKENT).strftime('%H:%M')
        print('\nthe announced alerts (times Asia/Tashkent; the date is New York\'s), bought at the level, +20% / -10% and kept over the band')
        kept = {(t['tk'], t['t']): t for t in trades(said, at_level, EXITS[-1][1])}
        for t in trades(said, at_level, plan):
            k = kept.get((t['tk'], t['t']))
            print(f"  {t['day']:%m-%d} {t['tk']:<5} {fmt(t['t'])} over {t['top']:<7.4g} push {t['push_pct']:>4.0f}% on {t['pvol']:>6.1f}x, {t['bars']:>2} candles back to the {t['off']:<5}, "
                  f"up {t['gain_pct']:>4.0f}% | bought {t['E']:<7.4g} | {t['how']:<15} {t['pct']:+6.1f}% at {fmt(t['one'][t['k']]['t'])}"
                  + ('' if k is None else f" | kept over the band: {k['how']:<22} {k['pct']:+6.1f}%"))


if __name__ == '__main__':
    main()
