"""TradingView's Cumulative Volume Delta under the 3-minute chart: is a red delta candle worth an exit?

The operator, 2026-12-06, with the CVD indicator ("CVD 3 Time 1": the delta of each 3-minute candle, read from the
one-minute candles inside it) under two charts of TWG: "does tv's CumulativeVolumeDelta indicator help with exits, at
least when trading manually?"

What the indicator is. TradingView has no trade-by-trade tape here: it takes each lower-timeframe candle (one minute)
whole, as bought when it closed over its open and as sold when it closed under it (a candle that closed where it opened
goes by its close against the close before, and failing that by the candle before it), and adds those up inside the
3-minute candle. So a 3-minute candle's delta is the volume of its green minutes less the volume of its red minutes: the
price's own direction, weighted by volume, at one-minute resolution. This script builds exactly that from the helper's
one-minute candles.

1. What follows a candle, by its delta. Every 3-minute candle of a stock in play (after its first real POP alert of the
   day, 04:00-16:00 New York): the close 1, 3 and 10 candles later against this close, by the candle's delta, and by
   the delta against the candle's own colour (a green candle with a red delta is the one case where the indicator says
   something the candle does not).
2. As an exit on the POP plan's trades (pop_early_exit_study.py's: a buy stop 1% over the POP candle's high for 15
   minutes, all sold at +20%, stop -10%). A sign is asked at a 3-minute candle's close and sold at the next one-minute
   open, the trade's own stop and target standing:
     a red delta                         this candle's delta under zero
     a big red delta                     under zero and at least 1x / 2x the average size of the 10 deltas before it
     a red delta of half the candle      at least half the candle's volume sold on balance
     two red deltas running
     the sum since the buy under zero    the cumulative delta from the buy's candle on
   each also "in profit" only (the last close over the buy's price: the sign as a way to keep a gain), and "after +10%"
   (only once the trade has been 10% up).
3. As the only way out on the upside: no target at all, the stop -10%, sold at the sign. Is the delta a better seller
   than the fixed +20%?

4. As a watch, not a sell (the operator, the same day: "or, treat it's red candle as a watch and be prepared to sell
   signal?"). A red delta candle arms a level, its own low, for the next two 3-minute candles; the trade is sold only
   if a one-minute candle then trades under that level (at the next minute's open: a person who sees it break and
   sells). A later red delta candle moves the level to its own low. Beside it the same watch armed by any red CANDLE,
   with no delta at all: what the delta adds to the plain chart.

`--pess` counts the low of the buy's own one-minute candle as after the buy. Their own day's files only.

Usage: python3 -I -B pop_cvd_study.py <the helper's candles folder> --pops <real_pops.csv> [--pess]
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
import live_start_study as ls  # noqa: E402
import pop_break_study as pb  # noqa: E402
import pop_early_exit_study as ee  # noqa: E402
import pop_tf_study as pt  # noqa: E402
from bk_tf_study import load, aggregate, minute_of, ET  # noqa: E402


def minute_signs(rows):
    """TradingView's reading of each lower-timeframe candle: +1 bought, -1 sold (its close against its open; a doji by its
    close against the close before; failing that as the candle before it)."""
    out, last = [], 0
    for i, r in enumerate(rows):
        s = 1 if r['c'] > r['o'] else -1 if r['c'] < r['o'] else 0
        if s == 0 and i > 0:
            s = 1 if r['c'] > rows[i - 1]['c'] else -1 if r['c'] < rows[i - 1]['c'] else last
        last = s
        out.append(s)
    return out


def deltas(rows, bars):
    """The delta of each 3-minute candle (in `bars`' order) from the one-minute candles inside it."""
    by = collections.defaultdict(float)
    for r, s in zip(rows, minute_signs(rows)):
        by[ee.bucket(r['t'])] += s * r['v']
    return [by.get(b['t'], 0.0) for b in bars]


# ---- the signs on a 3-minute candle b of trade c (c['cvd'] = the deltas, lined up with c['bars'])

def red(c, b, s):
    return c['cvd'][b] < 0


def big_red(mult):
    def test(c, b, s):
        d = c['cvd']
        before = [abs(x) for x in d[max(0, b - 10):b]]
        return d[b] < 0 and bool(before) and abs(d[b]) >= mult * statistics.fmean(before) > 0
    return test


def half_red(c, b, s):
    v = c['bars'][b]['v']
    return v > 0 and c['cvd'][b] <= -0.5 * v


def two_red(c, b, s):
    return c['cvd'][b] < 0 and c['cvd'][b - 1] < 0


def sum_red(c, b, s):
    b0 = c['index'].get(ee.bucket(c['one'][c['j']]['t']))
    return b0 is not None and sum(c['cvd'][b0:b + 1]) < 0


# ---- the divergence: the price up, the delta down (the operator, 2026-12-07, watching LICN and POAS live with the
# seconds' delta under the chart: "appeared bearish divergence and price dropped")

def fill_bar(c):
    return c['index'].get(ee.bucket(c['one'][c['j']]['t']))


def green_red(c, b, s):
    """Selling inside a green candle."""
    return c['bars'][b]['c'] > c['bars'][b]['o'] and c['cvd'][b] < 0


def big_green_red(mult):
    inner = big_red(mult)
    return lambda c, b, s: c['bars'][b]['c'] > c['bars'][b]['o'] and inner(c, b, s)


def high_red(c, b, s):
    """The highest high since the buy made or met again (within 1%) by a candle whose delta is red."""
    b0 = fill_bar(c)
    if b0 is None or b <= b0:
        return False
    return c['bars'][b]['h'] >= 0.99 * max(x['h'] for x in c['bars'][b0:b]) and c['cvd'][b] < 0


def weaker_high(c, b, s):
    """That high met again or passed on under half the delta of the candle that made it (which was bought into)."""
    b0 = fill_bar(c)
    if b0 is None or b <= b0:
        return False
    hb = max(range(b0, b), key=lambda i: c['bars'][i]['h'])
    return c['bars'][b]['h'] >= 0.99 * c['bars'][hb]['h'] and c['cvd'][hb] > 0 and c['cvd'][b] < 0.5 * c['cvd'][hb]


def gated(test, how):
    """`how` 'profit': only while the last close is over the buy's price; 'up10': only once a high since the buy has
    been 10% over it; None: always."""
    def rule(c):
        inner = ee.on_3m(test)(c)[1]

        def sign(k):
            if not inner(k):
                return False
            one, j, E = c['one'], c['j'], c['E']
            if how == 'profit':
                return one[k]['c'] > E
            if how == 'up10':
                return max(r['h'] for r in one[j:k + 1]) >= E * 1.10
            return True
        return None, sign
    return rule


def red_candle(c, b, s):
    bar = c['bars'][b]
    return bar['c'] < bar['o']


def big_red_candle(mult):
    """The plain chart's own "big red": a red candle on at least `mult` times the average volume of the 10 before it."""
    def test(c, b, s):
        bars = c['bars']
        before = [x['v'] for x in bars[max(0, b - 10):b]]
        return bars[b]['c'] < bars[b]['o'] and bool(before) and bars[b]['v'] >= mult * statistics.fmean(before) > 0
    return test


def watch(test, how, hold=2):
    """`test` on a 3-minute candle arms its low for the next `hold` candles; a one-minute candle under that low is the
    sign. `how` as in `gated` (asked when the level breaks)."""
    def rule(c):
        one, j, E, bars, index = c['one'], c['j'], c['E'], c['bars'], c['index']
        state = {'level': None, 'until': -1}

        def sign(k):
            b = index.get(ee.bucket(one[k]['t']))
            if b is None or b < 2:
                return False
            hit = state['level'] is not None and b <= state['until'] and one[k]['l'] < state['level']
            closes = k + 1 < len(one) and ee.bucket(one[k + 1]['t']) != ee.bucket(one[k]['t'])
            if closes and test(c, b, state):
                state['level'], state['until'] = bars[b]['l'], b + hold          # armed from the next candle on
            if not hit:
                return False
            if how == 'profit':
                return one[k]['c'] > E
            if how == 'up10':
                return max(r['h'] for r in one[j:k + 1]) >= E * 1.10
            return True
        return None, sign
    return rule


SIGNS = (('a red delta', red), ('a big red delta (1x the 10 before)', big_red(1.0)), ('a big red delta (2x the 10 before)', big_red(2.0)),
         ('a red delta of half the candle', half_red), ('two red deltas running', two_red), ('the sum since the buy under zero', sum_red))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('candles')
    ap.add_argument('--pops', required=True)
    ap.add_argument('--pess', action='store_true')
    args = ap.parse_args()
    ee.PESS = args.pess
    data = load(args.candles)
    own = {(os.path.basename(f)[:-5], datetime.date.fromisoformat(os.path.basename(os.path.dirname(f)))) for f in glob.glob(os.path.join(args.candles, '*', '*.json'))}
    data = {k: v for k, v in data.items() if k in own}
    days = sorted({d for _, d in data})

    # ---- 1. what follows a candle, by its delta
    first_pop = {}
    for tk, ts, _tf, weak, _price in csv.reader(open(args.pops)):
        t = datetime.datetime.fromtimestamp(int(ts), ET)                 # the New York day: the files' and the candles' own
        if weak != 'true' or t.date() >= datetime.date(2026, 12, 2):
            key = (tk, t.date())
            first_pop[key] = min(t, first_pop.get(key, t))
    rows_out = []                                                    # (delta / volume, green candle?, big?, fwd1, fwd3, fwd10)
    watches = []                                                     # red delta candles: (its low broke within 2 candles?, the close 10 on against the low / the close)
    for (tk, day), rows in data.items():
        if (tk, day) not in first_pop:
            continue
        bars = aggregate(rows, 3)
        d = deltas(rows, bars)
        for i, b in enumerate(bars):
            if b['t'].date() != day or b['t'] < first_pop[(tk, day)] or not 240 <= minute_of(b['t']) < 960 or b['v'] <= 0 or b['c'] < 0.5:
                continue
            if i + 10 >= len(bars) or bars[i + 10]['t'].date() != day:
                continue
            before = [abs(x) for x in d[max(0, i - 10):i]]
            big = bool(before) and statistics.fmean(before) > 0 and abs(d[i]) >= 2 * statistics.fmean(before)
            fwd = lambda n: (bars[i + n]['c'] / b['c'] - 1) * 100
            rows_out.append((d[i] / b['v'], b['c'] > b['o'], b['c'] < b['o'], big, fwd(1), fwd(3), fwd(10)))
            if d[i] < 0:
                broke = min(bars[i + 1]['l'], bars[i + 2]['l']) < b['l']
                watches.append((broke, (bars[i + 10]['c'] / (b['l'] if broke else b['c']) - 1) * 100))
    print(f"{len(data)} stock-days (their own day's files), {days[0]} → {days[-1]}; the delta of a 3-minute candle = the volume of its green minutes less its red minutes")
    print(f"\n1. WHAT FOLLOWS A 3-MINUTE CANDLE, BY ITS DELTA ({len(rows_out)} candles of stocks in play, after their first POP alert)")
    print(f"  {'':<52}{'candles':>8} {'next candle':>12} {'3 candles on':>13} {'10 candles on':>14} {'lower 10 on':>12}")

    def line(label, part):
        if not part:
            print(f"  {label:<52}{0:>8}")
            return
        m = lambda k: statistics.fmean(r[k] for r in part)
        print(f"  {label:<52}{len(part):>8} {m(4):>+11.2f}% {m(5):>+12.2f}% {m(6):>+13.2f}% {100 * sum(r[6] < 0 for r in part) / len(part):>11.0f}%")
    line('every candle', rows_out)
    line('a red delta', [r for r in rows_out if r[0] < 0])
    line('a green delta', [r for r in rows_out if r[0] > 0])
    line('a big red delta (2x the 10 before)', [r for r in rows_out if r[0] < 0 and r[3]])
    line('a big green delta (2x the 10 before)', [r for r in rows_out if r[0] > 0 and r[3]])
    line('a red delta of half the candle and more', [r for r in rows_out if r[0] <= -0.5])
    print('  the delta against the candle\'s own colour:')
    line('  a red candle, a red delta', [r for r in rows_out if r[2] and r[0] < 0])
    line('  a red candle, a green delta', [r for r in rows_out if r[2] and r[0] > 0])
    line('  a green candle, a green delta', [r for r in rows_out if r[1] and r[0] > 0])
    line('  a green candle, a red delta (selling inside it)', [r for r in rows_out if r[1] and r[0] < 0])
    print('  a red delta as a watch (its low breaks within the next 2 candles, or not; the close 10 candles on against the price sold at / held at):')
    for label, part in (('  the low breaks: sold there', [w for w in watches if w[0]]), ('  the low holds: kept', [w for w in watches if not w[0]])):
        print(f"  {label:<52}{len(part):>8} {'':>12} {'':>13} {statistics.fmean(w[1] for w in part):>+13.2f}% {100 * sum(w[1] < 0 for w in part) / len(part):>11.0f}%")
    agree = sum((r[1] and r[0] > 0) or (r[2] and r[0] < 0) for r in rows_out)
    coloured = sum(r[1] or r[2] for r in rows_out)
    print(f"  the delta has the candle's own colour on {100 * agree / coloured:.0f}% of the candles that have one")

    # ---- 2 and 3. as an exit on the plan's trades
    pt.RANGES = ls.ONE
    cands = ee.pops(data)
    cache = {}
    for c in cands:
        key = (c['tk'], c['day'])
        if key not in cache:
            cache[key] = deltas(data[key], c['bars'])
        c['cvd'] = cache[key]
    filled = []
    for c in cands:
        f = pb.stop_buy(c, c['high'] * 1.01, 15)
        if f is not None:
            filled.append(dict(c, j=f[0], E=f[1]))
    filled.sort(key=lambda c: (c['one'][c['j']]['t'], c['sent']))

    def chosen(per_day):
        taken, n, out = set(), collections.Counter(), []
        for c in filled:
            key = (c['tk'], c['day'])
            if key in taken or (per_day and n[c['day']] >= per_day):
                continue
            taken.add(key)
            n[c['day']] += 1
            out.append(c)
        return out

    net_of = lambda c, pct, how: 3 * pct - ls.fees(dict(E=c['E'], pct=pct, how=how, quarter=False), 300, ls.fixed)

    def exits(title, rules, target):
        print(f'\n{title}')
        for per_day, lab in ((5, 'the plan: 5 a day'), (None, 'every fill (one trade a stock a day)')):
            trs = chosen(per_day)
            ee.TP = 20.0
            base = [ee.play(c, None) for c in trs]
            stopped = [i for i, (_, how) in enumerate(base) if how == 'stop']
            won = [i for i, (_, how) in enumerate(base) if how == 'take-profit']
            print(f"\n  {lab}: {len(trs)} trades; as set {len(won)} reach +20%, {len(stopped)} are stopped{'; the buy minute\'s low counted' if ee.PESS else ''}")
            print(f"  {'':<52}{'win':>5} {'avg':>7} {'net':>7} {'no best 2':>9} {'days +':>6}   {'losers sold first':>22}   {'winners sold first':>22}   " + ' / '.join(f'{d:%m-%d}' for d in days))
            for name, rule in rules:
                ee.TP = 20.0 if rule is None else target
                got = [ee.play(c, rule) for c in trs]
                ee.TP = 20.0
                net = [net_of(c, pct, how) for c, (pct, how) in zip(trs, got)]
                per = [sum(n for n, c in zip(net, trs) if c['day'] == d) for d in days]
                cut = [got[i][0] for i in stopped if got[i][1] != 'stop' or got[i][0] > base[i][0] + 0.01]
                hurt = [got[i][0] for i in won if got[i][1] != 'take-profit']
                cut_s = f"{len(cut):>2} of {len(stopped):<2} at {statistics.fmean(cut):+5.1f}%" if cut else f" 0 of {len(stopped):<2}          "
                hurt_s = f"{len(hurt):>2} of {len(won):<2} at {statistics.fmean(hurt):+5.1f}%" if hurt else f" 0 of {len(won):<2}          "
                print(f"  {name:<52}{100 * sum(n > 0 for n in net) / len(net):>4.0f}% {statistics.fmean(p for p, _ in got):>+6.1f}% {sum(net):>+6.0f}$ {sum(sorted(net, reverse=True)[2:]):>+8.0f}$ "
                      f"{sum(x > 0 for x in per):>3}/{len(days)}   {cut_s:>22}   {hurt_s:>22}   " + ' / '.join(f'{x:+.0f}' for x in per))

    rules = [('as set: all at +20%, stop -10%', None)]
    for name, test in SIGNS:
        rules.append((name, gated(test, None)))
        rules.append((f'…in profit only', gated(test, 'profit')))
        rules.append((f'…after the trade was 10% up', gated(test, 'up10')))
    exits('2. THE DELTA AS AN EXIT, the stop -10% and the target +20% standing (asked at each 3-minute close, sold at the next minute\'s open)', rules, 20.0)
    runs = [('as set: all at +20%, stop -10%', None)]
    for name, test in SIGNS:
        runs.append((name, gated(test, 'profit')))
        runs.append((f'…after the trade was 10% up', gated(test, 'up10')))
    exits('3. NO TARGET: the stop -10%, and out at the sign only (the sign asked in profit, or once the trade was 10% up)', runs, 100000.0)
    WATCHES = (('a red delta', red), ('a big red delta (2x the 10 before)', big_red(2.0)), ('a red delta of half the candle', half_red),
               ('any red candle (no delta: the plain chart)', red_candle), ('a red candle on 2x volume (no delta)', big_red_candle(2.0)))
    watched = [('as set: all at +20%, stop -10%', None)]
    for name, test in WATCHES:
        watched.append((f'watch: {name}', watch(test, None)))
        watched.append(('…in profit only', watch(test, 'profit')))
        watched.append(('…after the trade was 10% up', watch(test, 'up10')))
    exits('4. THE DELTA AS A WATCH: sold only when the price then trades under the watch candle\'s low within 2 candles; the stop and the +20% target standing', watched, 20.0)
    free = [('as set: all at +20%, stop -10%', None)]
    for name, test in WATCHES:
        free.append((f'watch: {name}, in profit', watch(test, 'profit')))
        free.append(('…after the trade was 10% up', watch(test, 'up10')))
    exits('4b. THE SAME WATCH WITH NO TARGET: the stop -10%, out only when a watch candle\'s low breaks', free, 100000.0)

    # ---- 6. the divergence as an exit
    DIV = (('a green candle with a red delta', green_red), ('a green candle with a big red delta (2x)', big_green_red(2.0)),
           ('a new high since the buy on a red delta', high_red), ('the high met again on under half its delta', weaker_high))
    rules = [('as set: all at +20%, stop -10%', None)]
    for name, test in DIV:
        rules.append((name, gated(test, None)))
        rules.append(('…in profit only', gated(test, 'profit')))
    exits('6. THE DIVERGENCE (the price up, the delta down) AS AN EXIT, the stop -10% and the target +20% standing', rules, 20.0)
    runs = [('as set: all at +20%, stop -10%', None)]
    for name, test in DIV:
        runs.append((f'{name}, in profit', gated(test, 'profit')))
        runs.append(('…after the trade was 10% up', gated(test, 'up10')))
    exits('6b. THE SAME WITH NO TARGET: the stop -10%, and out at the sign only', runs, 100000.0)

    # ---- 5. the delta as an ENTRY filter (the operator, 12-06, on FGL: "shouldn't we add a filter by the red candle of our
    # VD-s indicator when we entering POP trade?"). What is known before the fill: the POP candle's delta, and the deltas
    # of the candles that finished between the alert and the fill. The fill candle's own delta is known at its close only.
    print("\n5. THE DELTA AS AN ENTRY FILTER (the plan's buy and exit; the delta from the one-minute candles inside each 3-minute candle)")

    def tags(c):
        fi = c['index'][ee.bucket(c['one'][c['j']]['t'])]
        between = c['cvd'][c['pi'] + 1:fi]
        last = c['cvd'][fi - 1] if fi - 1 >= c['pi'] else c['cvd'][c['pi']]
        return dict(pop=c['cvd'][c['pi']], any_red=any(x < 0 for x in between), last=last, fill=c['cvd'][fi], waited=fi - c['pi'] - 1)

    def picked(per_day, keep):
        taken, n, out = set(), collections.Counter(), []
        for c in filled:
            key = (c['tk'], c['day'])
            if key in taken or (per_day and n[c['day']] >= per_day) or not keep(tags(c)):
                continue
            taken.add(key)
            n[c['day']] += 1
            out.append(c)
        return out
    ee.TP = 20.0
    FILTERS = (('as set: every POP', lambda g: True),
               ('skip when the POP candle\'s delta is red', lambda g: g['pop'] >= 0),
               ('…only those (the POP candle\'s delta red)', lambda g: g['pop'] < 0),
               ('skip when a candle between the POP and the fill was red', lambda g: not g['any_red']),
               ('…only those', lambda g: g['any_red']),
               ('skip when the last candle finished before the fill was red', lambda g: g['last'] >= 0),
               ('…only those', lambda g: g['last'] < 0),
               ('HINDSIGHT: the fill candle itself closed with a green delta', lambda g: g['fill'] >= 0),
               ('HINDSIGHT: the fill candle itself closed with a red delta', lambda g: g['fill'] < 0))
    for per_day, lab in ((5, 'the plan: 5 a day'), (None, 'every fill (one trade a stock a day)')):
        print(f"\n  {lab}")
        print(f"  {'':<62}{'trades':>6} {'win':>5} {'avg':>7} {'net':>7} {'no best 2':>9} {'days +':>6}   " + ' / '.join(f'{d:%m-%d}' for d in days))
        for name, keep in FILTERS:
            trs = picked(per_day, keep)
            if not trs:
                print(f"  {name:<62}{0:>6}")
                continue
            got = [ee.play(c, None) for c in trs]
            net = [net_of(c, pct, how) for c, (pct, how) in zip(trs, got)]
            per = [sum(n for n, c in zip(net, trs) if c['day'] == d) for d in days]
            print(f"  {name:<62}{len(trs):>6} {100 * sum(n > 0 for n in net) / len(net):>4.0f}% {statistics.fmean(p for p, _ in got):>+6.1f}% {sum(net):>+6.0f}$ "
                  f"{sum(sorted(net, reverse=True)[2:]):>+8.0f}$ {sum(x > 0 for x in per):>3}/{len(days)}   " + ' / '.join(f'{x:+.0f}' for x in per))
    # the candle the buy fills in (the operator: "the red delta must be for the candle which we're entering, not for the candle
    # where POP mark drawn"): what of it is known as the buy fills (its minutes before the fill's minute), and what can be done
    # once it has closed red (sold at the next minute's open)
    signs_of = {}

    def before_fill(c):
        """(the minutes of the fill's candle that finished before the fill's minute, their delta)"""
        key = (c['tk'], c['day'])
        if key not in signs_of:
            signs_of[key] = minute_signs(c['one'])
        fb = ee.bucket(c['one'][c['j']]['t'])
        ks = [k for k in range(max(0, c['j'] - 2), c['j']) if ee.bucket(c['one'][k]['t']) == fb]
        return len(ks), sum(signs_of[key][k] * c['one'][k]['v'] for k in ks)

    def closed_red(extra=None):
        def rule(c):
            fb = ee.bucket(c['one'][c['j']]['t'])
            fi = c['index'][fb]

            def sign(k):
                last = ee.bucket(c['one'][k]['t']) == fb and (k + 1 >= len(c['one']) or ee.bucket(c['one'][k + 1]['t']) != fb)
                return last and c['cvd'][fi] < 0 and (extra is None or extra(c, k, fi))
            return None, sign
        return rule
    big = lambda c, k, fi: abs(c['cvd'][fi]) >= 2 * statistics.fmean(abs(x) for x in c['cvd'][max(0, fi - 10):fi] or [0.0])
    for per_day, lab in ((5, 'the plan: 5 a day'), (None, 'every fill (one trade a stock a day)')):
        print(f"\n  THE FILL'S OWN CANDLE, {lab}")
        print(f"  {'':<62}{'trades':>6} {'win':>5} {'avg':>7} {'net':>7} {'no best 2':>9} {'days +':>6}   " + ' / '.join(f'{d:%m-%d}' for d in days))

        def show(name, trs, rule=None):
            if not trs:
                print(f"  {name:<62}{0:>6}")
                return
            got = [ee.play(c, rule) for c in trs]
            net = [net_of(c, pct, how) for c, (pct, how) in zip(trs, got)]
            per = [sum(n for n, c in zip(net, trs) if c['day'] == d) for d in days]
            early = sum(how == 'early' for _, how in got)
            print(f"  {name:<62}{len(trs):>6} {100 * sum(n > 0 for n in net) / len(net):>4.0f}% {statistics.fmean(p for p, _ in got):>+6.1f}% {sum(net):>+6.0f}$ "
                  f"{sum(sorted(net, reverse=True)[2:]):>+8.0f}$ {sum(x > 0 for x in per):>3}/{len(days)}   " + ' / '.join(f'{x:+.0f}' for x in per) + (f"   [{early} sold at the candle's close]" if rule else ''))
        base = picked(per_day, lambda g: True)
        show('as set', base)
        show('known AT the fill: it comes in the candle\'s first minute', [c for c in base if before_fill(c)[0] == 0])
        show('…later, the candle\'s delta green up to that minute', [c for c in base if before_fill(c)[0] > 0 and before_fill(c)[1] >= 0])
        show('…later, the candle\'s delta RED up to that minute', [c for c in base if before_fill(c)[0] > 0 and before_fill(c)[1] < 0])
        show('AFTER it: sold at the fill candle\'s close when it closed red', base, closed_red())
        show('…only when it closed red and under the buy\'s price', base, closed_red(lambda c, k, fi: c['one'][k]['c'] < c['E']))
        show('…only when the red delta is 2x the 10 before', base, closed_red(big))
    every = picked(None, lambda g: True)
    w = [tags(c)['waited'] for c in every]
    print(f"\n  of {len(every)} fills, {sum(x <= 0 for x in w)} came in the candle right after the POP (nothing finished in between), "
          f"{sum(x == 1 for x in w)} one candle later, {sum(x >= 2 for x in w)} later still")


if __name__ == '__main__':
    main()
