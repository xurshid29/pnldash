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

  as the POP is set   (the operator, 12-06: "what we measure same as our current POP configured?") the helper's own
                      settings on the purple alerts: a buy stop 1% over a high, its limit 1% over that, 15 minutes; the
                      exits from that trigger, all at +20%, stop -10%, and the same with a trade kept past +20% over
                      the band; one trade a stock a day, the first five fills of a day, $300 each. "A high" two ways:
                      the level itself (the push's high, the order sent as the alert fires) and, as for a POP, the
                      alert candle's own high (the order sent at that candle's close).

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
from bk_tf_study import load, aggregate, ET  # noqa: E402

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
        t = datetime.datetime.fromtimestamp(int(ts), ET)                 # the New York day: the files' and the candles' own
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

    def trades(alerts, buy, exit_, per_day=None, once=False):
        """`once`: one trade a stock a day (the helper's rule), not only one at a time."""
        got = []
        for a in alerts:
            f = buy(a)
            if f is not None and a['one'][f[0]]['t'] >= a['seen']:
                got.append((a['one'][f[0]]['t'], a, f))
        out, busy, n = [], {}, collections.Counter()
        for when, a, (j, E) in sorted(got, key=lambda x: x[0]):
            key = (a['tk'], a['day'])
            if (key in busy and (once or when <= busy[key])) or (per_day and n[a['day']] >= per_day):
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

    # ---- the helper's POP settings on the purple alerts
    def stop_over(a, high, from_t):
        """A buy stop 1% over `high`, limit 1% over that, from `from_t` for 15 minutes → (j, E) or None."""
        trigger = high * 1.01
        for k, r in enumerate(a['one']):
            if r['t'] < from_t:
                continue
            if r['t'] >= from_t + datetime.timedelta(minutes=15):
                return None
            if r['h'] >= trigger:
                E = max(trigger, r['o'])
                return (k, E) if E <= trigger * 1.01 else None
        return None

    def over_level(a):
        """The order goes out as the alert fires: from the minute that broke the level."""
        k = next((k for k, r in enumerate(a['one']) if a['t'] <= r['t'] < a['t'] + span and r['h'] > a['top']), None)
        return None if k is None else stop_over(a, a['top'], a['one'][k]['t'])

    def over_candle(a):
        """As a POP's: at the alert candle's close, 1% over that candle's high."""
        i = next((i for i, b in enumerate(a['bars3']) if b['t'] == a['t']), None)
        return None if i is None else stop_over(a, a['bars3'][i]['h'], a['t'] + span)

    PLAN = (('all at +20%, stop -10%', lambda a, j, E: bb.play(a['one'], j, E, E * 0.9, E * 1.2)),
            ('…a trade kept past +20% over the band', lambda a, j, E: bb.play_run(a['one'], j, E, a['bars3'], a['basis'], a['upper'], 'band', 10)))
    print('\nAS THE POP IS SET: a buy stop 1% over a high for 15 minutes, one trade a stock a day, $300')
    print(f"  {'':<62}   " + '   '.join(f"{name + ': trades, win, avg, net, no best 2, days +':<72}" for name, _ in PLAN))
    for set_name, alerts in (('the purple alerts', said), ('the purple alerts with "pullback 10 candles+" set', [a for a in long_base if a['said']])):
        for buy_name, buy in (('1% over the level, as the alert fires', over_level), ('1% over the alert candle\'s high, at its close', over_candle)):
            for per_day, lab in ((5, 'the first 5 fills a day (the plan)'), (None, 'every fill')):
                label = f"{set_name}: {buy_name}, {lab}"
                print(f"  {label:<62}" if len(label) <= 62 else f"  {label}\n  {'':<62}", end='')
                print('   ' + '   '.join(f"{cell(trades(alerts, buy, fn, per_day, once=True)):<72}" for _, fn in PLAN))

    # ---- the BRKs that break a yellow POP (the operator, 12-06, on LICN: "can we measure BRKs only when they break yellow POPs?")
    yellow = collections.defaultdict(list)                   # (ticker, New York day) → the real yellow POP alerts: (the candle's start, its end)
    for tk, ts, tf, weak, _price in csv.reader(open(args.pops)):
        if weak != 'true':
            end = datetime.datetime.fromtimestamp(int(ts), ET).replace(second=0, microsecond=0)      # the alert comes seconds after its candle's close
            yellow[(tk, end.date())].append((end - datetime.timedelta(minutes=int(tf)), end))
    marks = collections.defaultdict(list)                    # every BRK mark of the stock-day, gray ones too
    for a in built:
        marks[(a['tk'], a['day'])].append(a['t'])

    def pop_of(a):
        """The last yellow POP before this BRK's candle → what the BRK is to it, or None when the stock had none yet."""
        before = [(ps, pe) for ps, pe in yellow.get((a['tk'], a['day']), ()) if pe <= a['t']]
        if not before:
            return None
        ps, pe = max(before, key=lambda x: x[1])
        own = max((r['h'] for r in a['one'] if ps <= r['t'] < pe), default=None)          # the POP candle's high
        since = max((b['h'] for b in a['bars3'] if ps - span < b['t'] < a['t'] and b['t'] + span > ps), default=None)
        return dict(mins=(a['t'] - pe).total_seconds() / 60, new_high=since is not None and a['top'] >= since * 0.99999,
                    own=own is not None and abs(a['top'] / own - 1) <= 0.0005,
                    first=not any(pe <= t < a['t'] for t in marks[(a['tk'], a['day'])]))
    for a in built:
        a['pop'] = pop_of(a)
    hit = lambda a: a['pop'] is not None and a['pop']['new_high']
    pop_groups = [('every purple BRK', said),
                  ('purple, a yellow POP earlier that day', [a for a in said if a['pop'] is not None]),
                  ('…and the BRK is a new high since that POP', [a for a in said if hit(a)]),
                  ('……the first mark after the POP (its line)', [a for a in said if hit(a) and a['pop']['first']]),
                  ('……the level is the POP candle\'s own high', [a for a in said if hit(a) and a['pop']['own']]),
                  ('……within 15 min of the POP (the helper\'s wait)', [a for a in said if hit(a) and a['pop']['mins'] <= 15]),
                  ('……15 to 60 min after it', [a for a in said if hit(a) and 15 < a['pop']['mins'] <= 60]),
                  ('……later than 60 min', [a for a in said if hit(a) and a['pop']['mins'] > 60]),
                  ('purple, no yellow POP before it that day', [a for a in said if a['pop'] is None]),
                  ('gray too: a new high since a yellow POP', [a for a in built if hit(a)]),
                  ('…the first mark after the POP (its line)', [a for a in built if hit(a) and a['pop']['first']]),
                  ('……and within 15 min of the POP', [a for a in built if hit(a) and a['pop']['first'] and a['pop']['mins'] <= 15]),
                  ('……and later than 15 min', [a for a in built if hit(a) and a['pop']['first'] and a['pop']['mins'] > 15]),
                  ('…the level is the POP candle\'s own high', [a for a in built if hit(a) and a['pop']['own']])]
    table('BRKs THAT BREAK A YELLOW POP, bought at the level', pop_groups, at_level)
    table('BRKs THAT BREAK A YELLOW POP, bought a minute later', pop_groups, minute_later)
    table('BRKs THAT BREAK A YELLOW POP, at the level, only the first 5 buys of a day', pop_groups[:4] + pop_groups[9:11], at_level, per_day=5)

    # the same groups under the helper's POP settings (the operator: "measure this with any BRKs with yellow POPs, with the current POPs configuration")
    had = lambda a: a['pop'] is not None
    late = lambda a, lo, hi: hit(a) and lo < a['pop']['mins'] <= hi
    print('\nBRKs WITH A YELLOW POP, AS THE POP IS SET: a buy stop 1% over the level as the alert fires, for 15 minutes, one trade a stock a day, $300')
    print(f"  {'':<62}   " + '   '.join(f"{name + ': trades, win, avg, net, no best 2, days +':<72}" for name, _ in PLAN))
    for label, alerts in (('ANY BRK (gray too), a yellow POP earlier that day', [a for a in built if had(a)]),
                          ('…a new high since that POP', [a for a in built if hit(a)]),
                          ('……within 15 min of the POP', [a for a in built if late(a, -1, 15)]),
                          ('……15 to 60 min after it', [a for a in built if late(a, 15, 60)]),
                          ('……more than 60 min after it', [a for a in built if late(a, 60, 1e9)]),
                          ('any BRK, no yellow POP before it that day', [a for a in built if not had(a)]),
                          ('PURPLE only, a yellow POP earlier that day', [a for a in said if had(a)]),
                          ('…a new high since that POP', [a for a in said if hit(a)]),
                          ('……within 15 min of the POP', [a for a in said if late(a, -1, 15)]),
                          ('……15 to 60 min after it', [a for a in said if late(a, 15, 60)]),
                          ('……more than 60 min after it', [a for a in said if late(a, 60, 1e9)]),
                          ('GRAY only, a yellow POP earlier that day', [a for a in built if had(a) and not a['said']])):
        for per_day, lab in ((5, 'first 5 a day'), (None, 'every fill')):
            name = f"{label}: {lab}"
            print(f"  {name:<62}   " + '   '.join(f"{cell(trades(alerts, over_level, fn, per_day, once=True)):<72}" for _, fn in PLAN))

    # ---- the break candle's close over the line, else the next break (the operator, 2026-12-08: "can we measure purple
    # BRKs, only if the candle's close (maybe lower timeframes than 3min) which contains purple BRK is above the white
    # breakout line, or if it's closed below it then wait for price to break it? And it's exit rule is current POP rule,
    # and also stop -15%")
    WAIT_MIN = 30

    def break_candle(a, minutes):
        """The `minutes`-minute candle (on the clock) the break came in → (the index of its last one-minute candle, its
        end, whether it closed over the line), or None when the break is not in the candles."""
        one = a['one']
        k0 = next((k for k, r in enumerate(one) if a['t'] <= r['t'] < a['t'] + span and r['h'] > a['top']), None)
        if k0 is None:
            return None
        m = one[k0]['t'].hour * 60 + one[k0]['t'].minute
        end = one[k0]['t'].replace(second=0, microsecond=0) + datetime.timedelta(minutes=minutes - m % minutes)
        kc = max(k for k in range(k0, len(one)) if one[k]['t'] < end)
        return kc, end, one[kc]['c'] > a['top']

    def on_close(minutes, which):
        """`which` 'over': the candle closed over the line, bought at the next one-minute open. 'again': it closed at or
        under it, and the price trades over the line again within WAIT_MIN minutes of that close (a buy stop at the line,
        limit 1% over). 'both': the one or the other."""
        def buy(a):
            found = break_candle(a, minutes)
            if found is None:
                return None
            kc, end, over = found
            one = a['one']
            if over:
                if which == 'again' or kc + 1 >= len(one):
                    return None
                a['at_open'] = True                         # the whole of that minute comes after the buy
                return kc + 1, one[kc + 1]['o']
            if which == 'over':
                return None
            for k in range(kc + 1, len(one)):
                if one[k]['t'] >= end + datetime.timedelta(minutes=WAIT_MIN):
                    return None
                if one[k]['h'] > a['top']:
                    E = max(a['top'], one[k]['o'])
                    a['at_open'] = one[k]['o'] >= a['top']
                    return (k, E) if E <= a['top'] * 1.01 else None
            return None
        return buy

    def with_stop(sl, kept):
        def exit_(a, j, E):
            was = bb.PESS
            bb.PESS = was or a.get('at_open', False)        # bought at an open: that minute's low is after the buy
            try:
                if kept:
                    return bb.play_run(a['one'], j, E, a['bars3'], a['basis'], a['upper'], 'band', 10, sl=sl)
                return bb.play(a['one'], j, E, E * (1 - sl / 100), E * 1.2)
            finally:
                bb.PESS = was
        return exit_
    CLOSE_EXITS = (('+20% / -10%', with_stop(10.0, False)), ('+20% / -15%', with_stop(15.0, False)),
                   ('kept over the band, stop -10%', with_stop(10.0, True)), ('kept over the band, stop -15%', with_stop(15.0, True)))

    def plain(buy):
        def f(a):
            a['at_open'] = False
            return buy(a)
        return f

    def later(a):
        got = minute_later(a)
        a['at_open'] = True
        return got
    print(f"\nTHE BREAK CANDLE'S CLOSE OVER THE LINE, ELSE THE NEXT BREAK: the {len(said)} purple alerts; a close over the line is bought at the next one-minute open, "
          f"a close under it waits {WAIT_MIN} min for a trade over the line")
    print(f"  {'':<62}   " + '   '.join(f"{name + ': trades, win, avg, net, no best 2, days +':<72}" for name, _ in CLOSE_EXITS))

    def close_row(label, buy, per_day=None, once=False):
        print(f"  {label:<62}   " + '   '.join(f"{cell(trades(said, buy, fn, per_day, once)):<72}" for _, fn in CLOSE_EXITS))
    close_row('for comparison: at the line, as the alert fires', plain(at_level))
    close_row('for comparison: a minute later, whatever the close', later)
    for minutes in (3, 2, 1):
        seen_ = [break_candle(a, minutes) for a in said]
        over_n = sum(1 for x in seen_ if x is not None and x[2])
        print(f"  the {minutes}-minute candle the break came in: closed over the line {over_n} of {sum(x is not None for x in seen_)}")
        close_row(f"  …over the line: bought at the next open", on_close(minutes, 'over'))
        close_row(f"  …at or under it: the next trade over the line", on_close(minutes, 'again'))
        close_row(f"  …the one or the other (the rule)", on_close(minutes, 'both'))
        close_row(f"  …the rule, one trade a stock a day, the first 5 a day", on_close(minutes, 'both'), 5, True)
        close_row(f"  …the rule, one trade a stock a day, every fill", on_close(minutes, 'both'), None, True)
        close_row(f"  …over the line only, one a stock a day, the first 5 a day", on_close(minutes, 'over'), 5, True)
        close_row(f"  …over the line only, one a stock a day, every fill", on_close(minutes, 'over'), None, True)

    # thin stocks (the operator, the same day, with a 2-minute chart of LCU: a purple BRK in a stock that trades a few
    # hundred shares a candle, the quote 5.82 x 6.34: "also, ignore such weak stocks maybe"). Two readings known as the
    # break comes: the dollars a minute traded in the ten minutes before it (a minute with no trade counts as none), and
    # how many of the thirty minutes before it had a trade at all.
    def thin(a):
        found = next((k for k, r in enumerate(a['one']) if a['t'] <= r['t'] < a['t'] + span and r['h'] > a['top']), None)
        if found is None:
            return None, None
        t0 = a['one'][found]['t']
        ten = [r for r in a['one'][max(0, found - 10):found] if r['t'] >= t0 - datetime.timedelta(minutes=10)]
        half = [r for r in a['one'][max(0, found - 30):found] if r['t'] >= t0 - datetime.timedelta(minutes=30)]
        return sum(r['v'] * r['c'] for r in ten) / 10, len(half)
    for a in said:
        a['usd_min'], a['mins30'] = thin(a)
    known = [a for a in said if a['usd_min'] is not None]
    print(f"\nTHIN STOCKS: the close over the line, bought at the next open, by what the stock traded before the break ({len(known)} purple alerts)")
    print(f"  {'':<62}   " + '   '.join(f"{name + ': trades, win, avg, net, no best 2, days +':<72}" for name, _ in CLOSE_EXITS[:2]))
    money = lambda x: f"${x / 1e3:.0f}K"
    cuts = ((0, 5e3), (5e3, 2e4), (2e4, 1e5), (1e5, float('inf')))
    for minutes in (2, 1, 3):
        buy = on_close(minutes, 'over')
        print(f"  the {minutes}-minute candle's close")
        for lo, hi in cuts:
            some = [a for a in known if lo <= a['usd_min'] < hi]
            label = f"    {'under ' + money(hi) if lo == 0 else money(lo) + ' and more' if hi == float('inf') else money(lo) + ' to ' + money(hi)} a minute ({len(some)} alerts)"
            print(f"  {label:<62}   " + '   '.join(f"{cell(trades(some, buy, fn)):<72}" for _, fn in CLOSE_EXITS[:2]))
        for label, some in ((f"    a trade in under 15 of the 30 minutes before ({sum(a['mins30'] < 15 for a in known)})", [a for a in known if a['mins30'] < 15]),
                            (f"    …in 15 and more ({sum(a['mins30'] >= 15 for a in known)})", [a for a in known if a['mins30'] >= 15])):
            print(f"  {label:<62}   " + '   '.join(f"{cell(trades(some, buy, fn)):<72}" for _, fn in CLOSE_EXITS[:2]))
        for floor in (5e3, 2e4):
            some = [a for a in known if a['usd_min'] >= floor]
            for per_day, lab in ((5, 'the first 5 a day'), (None, 'every fill')):
                label = f"    {money(floor)}+ a minute, one a stock a day, {lab}"
                print(f"  {label:<62}   " + '   '.join(f"{cell(trades(some, buy, fn, per_day, True)):<72}" for _, fn in CLOSE_EXITS[:2]))

    # small candles (the operator, the same day, with 2-minute charts of GEMI, whose candles are a percent or two, and
    # JLHL, whose candles are five and ten: "maybe we need to ignore the BRKs with such small candle, and enter to these
    # longer ones?"). Two readings known at the buy: how long the stock's candles have been (the average high-to-low of
    # the ten candles of the alert's timeframe before the break's, in % of their close), and how long the break's own
    # candle is (its high over its low, on the timeframe whose close is waited for).
    def candle_lengths(a, minutes):
        i = next((i for i, b in enumerate(a['bars3']) if b['t'] == a['t']), None)
        before = a['bars3'][max(0, i - 10):i] if i is not None else []
        usual = statistics.fmean((b['h'] - b['l']) / b['c'] * 100 for b in before if b['c'] > 0) if before else None
        found = break_candle(a, minutes)
        own = None
        if found is not None:
            kc, end, _ = found
            rows = [r for r in a['one'][max(0, kc - minutes):kc + 1] if r['t'] >= end - datetime.timedelta(minutes=minutes)]
            if rows and min(r['l'] for r in rows) > 0:
                own = (max(r['h'] for r in rows) / min(r['l'] for r in rows) - 1) * 100
        return usual, own
    print(f"\nSMALL CANDLES: the close over the line, bought at the next open, by how long the stock's candles are ({len(said)} purple alerts)")
    print(f"  {'':<62}   " + '   '.join(f"{name + ': trades, win, avg, net, no best 2, days +':<72}" for name, _ in CLOSE_EXITS[:2]))
    for minutes in (2, 1, 3):
        buy = on_close(minutes, 'over')
        for a in said:
            a['usual_len'], a['own_len'] = candle_lengths(a, minutes)
        print(f"  the {minutes}-minute candle's close")
        for key, words in (('usual_len', f"the ten {args.tf}-minute candles before: high to low"), ('own_len', f"the break's own {minutes}-minute candle: high over low")):
            vals = sorted(a[key] for a in said if a[key] is not None)
            if len(vals) < 9:
                continue
            lo, hi = vals[len(vals) // 3], vals[2 * len(vals) // 3]
            for label, want in ((f"    {words} under {lo:.1f}%", lambda a: a[key] is not None and a[key] < lo),
                                (f"    …{lo:.1f}% to {hi:.1f}%", lambda a: a[key] is not None and lo <= a[key] < hi),
                                (f"    …{hi:.1f}% and more", lambda a: a[key] is not None and a[key] >= hi)):
                some = [a for a in said if want(a)]
                print(f"  {label:<62}   " + '   '.join(f"{cell(trades(some, buy, fn)):<72}" for _, fn in CLOSE_EXITS[:2]))
        for floor in (2.0, 3.0):
            some = [a for a in said if a['usual_len'] is not None and a['usual_len'] >= floor]
            for per_day, lab in ((5, 'the first 5 a day'), (None, 'every fill')):
                label = f"    candles of {floor:g}%+ before, one a stock a day, {lab}"
                print(f"  {label:<62}   " + '   '.join(f"{cell(trades(some, buy, fn, per_day, True)):<72}" for _, fn in CLOSE_EXITS[:2]))
        for floor in (6.0, 10.0):
            some = [a for a in said if a['own_len'] is not None and a['own_len'] >= floor]
            label = f"    the break's own candle {floor:g}%+ long ({len(some)} alerts): every alert"
            print(f"  {label:<62}   " + '   '.join(f"{cell(trades(some, buy, fn)):<72}" for _, fn in CLOSE_EXITS[:2]))
            for per_day, lab in ((5, 'the first 5 a day'), (None, 'every fill')):
                label = f"    …one a stock a day, {lab}"
                print(f"  {label:<62}   " + '   '.join(f"{cell(trades(some, buy, fn, per_day, True)):<72}" for _, fn in CLOSE_EXITS[:2]))

    # the close entries with the helper's "kept past the take-profit" exit (the operator, the same day: "what if we
    # measure with runOverBand enabled? and compare with POP?")
    BAND = (CLOSE_EXITS[0], CLOSE_EXITS[2], CLOSE_EXITS[1], CLOSE_EXITS[3])      # the plan's stop, then -15%
    print(f"\nTHE CLOSE ENTRIES WITH THE BAND EXIT (auto.runOverBand: a trade over the band at +20% is kept, its stop to +10%, sold at a 3-minute close under the band)")
    print(f"  {'':<62}   " + '   '.join(f"{name + ': trades, win, avg, net, no best 2, days +':<72}" for name, _ in BAND))
    for minutes in (2, 1, 3):
        buy = on_close(minutes, 'over')
        for a in said:
            a['usual_len'], a['own_len'] = candle_lengths(a, minutes)
        long_ = [a for a in said if a['own_len'] is not None and a['own_len'] >= 10]
        print(f"  the {minutes}-minute candle's close over the line")
        for label, some, per_day, once in (('    every alert', said, None, False), ('    …one a stock a day, the first 5 a day', said, 5, True), ('    …one a stock a day, every fill', said, None, True),
                                           (f"    the break's candle 10%+ long: every alert", long_, None, False), ('    …one a stock a day, the first 5 a day', long_, 5, True),
                                           ('    …one a stock a day, every fill', long_, None, True)):
            print(f"  {label:<62}   " + '   '.join(f"{cell(trades(some, buy, fn, per_day, once)):<72}" for _, fn in BAND))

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
