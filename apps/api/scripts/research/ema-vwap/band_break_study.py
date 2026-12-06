"""Through the Bollinger upper band, back to its basis, then a break of the first push's high: is that break worth buying?

The operator, 2026-12-05, with four 3-minute charts of TWG (a white line at the first push's high, the break of it
marked) and three that failed: "first, price rallies through bb upper row then pulls back to its basis (or sometimes to
vwap, if its between upper and basis rows) then rises up and breaks that upper row level, with higher volume than
previous candles ... This setup works well with session's top movers."

The rule as measured, on 3-minute candles with the band of the operator's chart (20, 2, the basis an EMA of the closes):

  the push      a candle closes over the upper band; while the price stays away from the basis the push's high rises
                with every new high
  the pullback  a candle's low comes down to the basis (within `--tol` % over it), or to the session VWAP when that
                line lies between the basis and the upper band; the push's high so far is the level. With `--loose N` a
                fall of N % from the push's high counts too, short of the basis (two of the operator's four examples
                turn up before the basis is reached)
  the break     after it, the price trades over the level → the buy. It is off when a candle closes more than
                `--fail` % under the basis first, or after `--wait` candles
  two buys      "at the level": a buy stop at the level, limit 1% over it, played on one-minute candles (the volume of
                the breaking candle is not known yet when it fills);
                "at the close": the first 3-minute candle that closes over the level on at least `--vol` times the
                mean volume of the five candles before it, bought at the next one-minute open (if the level is broken
                on less, that candle is passed over and a later one may do it)

Each buy with the plan's exit (all at +20%, stop -10%), two smaller ones, and a stop under the pullback's low. One trade
a stock at a time; $300 a trade, net after floor_study.py's commission estimate; a stop sells 1% under its price.

Only breaks that come after the stock's first real POP alert of the day are counted (`--pops`, the alerts from
tier_events: ticker, epoch, tf, weak, price): a stock's candles were saved because it popped, so an earlier break is
seen with hindsight (vwap_reject_study.py). And only the stock-days whose file is in that day's own folder.

The breaks are then sorted by what the operator names: how far the stock is up on the day at the break (a top mover),
the breaking candle's volume against the five before it, and by how long the pullback lasted.

Usage: python3 -I -B band_break_study.py <the helper's candles folder> --pops <real_pops.csv> [--tol 1] [--fail 3]
       [--wait 60] [--vol 1.5] [--sma] [--list]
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
import session_high_study as sh  # noqa: E402
from bk_tf_study import load, aggregate, minute_of, ET  # noqa: E402

TASHKENT = datetime.timezone(datetime.timedelta(hours=5))
SLIP = 1.0
PESS = False        # --pess: the low of the buy's own one-minute candle counts as after the buy
THREE = datetime.timedelta(minutes=3)


def band(bars, n=20, mult=2.0, ema=True):
    """TradingView's Bollinger band on these candles → (basis, upper); the basis an EMA or the SMA of the closes."""
    c = [b['c'] for b in bars]
    basis, e, k = [], None, 2 / (n + 1)
    for i, x in enumerate(c):
        e = x if e is None else e + k * (x - e)
        basis.append(e if ema else (sum(c[i - n + 1:i + 1]) / n if i >= n - 1 else None))
    upper = [None if i < n - 1 or basis[i] is None else basis[i] + mult * statistics.pstdev(c[i - n + 1:i + 1]) for i in range(len(c))]
    return basis, upper


def breaks(bars, basis, upper, vwap, first, last, tol, fail, wait, loose=0.0):
    """The pattern on the day's 3-minute candles (indexes first..last) → [{push (the candle that closed over the band),
    top (the candle of the push's high), touch (the candle that came down to the basis), level, low (the pullback's low),
    to: 'basis' | 'vwap', i (the candle that trades over the level)}]"""
    out, state = [], None
    for i in range(first, last + 1):
        b, mid, up = bars[i], basis[i], upper[i]
        if mid is None or up is None:
            continue
        if state is None:
            if b['c'] > up:
                state = dict(phase='run', push=i, top=i, level=b['h'])
            continue
        if state['phase'] == 'run':
            if b['h'] > state['level']:
                state['level'], state['top'] = b['h'], i
                continue
            ref, to = mid, 'basis'
            if vwap[i] is not None and mid < vwap[i] < up:
                ref, to = vwap[i], 'vwap'
            if i > state['top'] and (b['l'] <= ref * (1 + tol / 100) or (loose > 0 and b['l'] <= state['level'] * (1 - loose / 100))):
                state.update(phase='pull', touch=i, low=b['l'], to=to if b['l'] <= ref * (1 + tol / 100) else 'part')
            continue
        # the pullback is in: the break, or the end of the wait
        if b['h'] > state['level']:
            out.append(dict(state, i=i))
            state = dict(phase='run', push=i, top=i, level=b['h']) if b['c'] > up else None
            continue
        state['low'] = min(state['low'], b['l'])
        if b['c'] < mid * (1 - fail / 100) or i - state['touch'] >= wait:
            state = None
    return out


def play(one, j, E, stop, target):
    """Bought at E in one-minute candle j (on the way up: its low may have come before) → (pct, how, k)."""
    for k in range(j, len(one)):
        o = one[k]['o']
        if one[k]['l'] <= stop and (k > j or PESS or one[k]['c'] <= stop):
            return (min(stop, o if k > j else stop) * (1 - SLIP / 100) / E - 1) * 100, 'stop', k
        if one[k]['h'] >= target:
            return (max(target, o if k > j else target) / E - 1) * 100, 'take-profit', k
    return (one[-1]['c'] / E - 1) * 100, 'open at the end', len(one) - 1


def bucket(t):
    m = t.hour * 60 + t.minute
    return t.replace(hour=m // 3 * 3 // 60, minute=m // 3 * 3 % 60, second=0, microsecond=0)


def play_run(one, j, E, bars, basis, upper, mode, floor, tp=20.0, sl=10.0):
    """The plan's exit with the target left open while the price is over the band (the operator, 2026-12-05: "what if
    we check before exitting at +20%, if it above the bb upper row keep running?"). When +tp% trades, the level is held
    against the upper band as the last finished 3-minute candle left it: at or under the band the shares are sold there,
    as now; over it they are kept, with a stop at +floor% of the buy, until a 3-minute candle closes under its upper band
    (`mode` 'band') or under its basis ('basis'); then they are sold at the next one-minute open.
    → (pct, how, k)"""
    target, stop = E * (1 + tp / 100), E * (1 - sl / 100)
    times = [b['t'] for b in bars]
    index = {t: i for i, t in enumerate(times)}
    running, keep = False, E * (1 + floor / 100)
    for k in range(j, len(one)):
        r, o = one[k], one[k]['o']
        if not running:
            if r['l'] <= stop and (k > j or PESS or r['c'] <= stop):
                return (min(stop, o if k > j else stop) * (1 - SLIP / 100) / E - 1) * 100, 'stop', k
            if r['h'] < target:
                continue
            b = index.get(bucket(r['t']))
            before = b - 1 if b is not None else max((i for i, t in enumerate(times) if t < r['t']), default=None)
            band_at = upper[before] if before is not None and before >= 0 else None
            if band_at is None or max(target, o if k > j else target) <= band_at:
                return (max(target, o if k > j else target) / E - 1) * 100, 'take-profit', k
            running = True                                           # over the band at the target: kept
            if r['c'] <= keep:
                return (keep * (1 - SLIP / 100) / E - 1) * 100, 'back to the floor', k
        elif r['l'] <= keep:
            return (min(keep, o) * (1 - SLIP / 100) / E - 1) * 100, 'back to the floor', k
        # at a 3-minute candle's close: is it still over the line?
        if k + 1 < len(one) and bucket(one[k + 1]['t']) != bucket(r['t']):
            b = index.get(bucket(r['t']))
            line_ = None if b is None else (upper[b] if mode == 'band' else basis[b])
            if line_ is not None and bars[b]['c'] < line_:
                return (one[k + 1]['o'] * (1 - SLIP / 100) / E - 1) * 100, 'closed under the ' + mode, k + 1
    return (one[-1]['c'] / E - 1) * 100, 'kept to the end' if running else 'open at the end', len(one) - 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('candles')
    ap.add_argument('--pops', required=True)
    ap.add_argument('--tol', type=float, default=1.0)
    ap.add_argument('--fail', type=float, default=3.0)
    ap.add_argument('--wait', type=int, default=60)
    ap.add_argument('--vol', type=float, default=1.5)
    ap.add_argument('--sma', action='store_true', help="the band's basis the SMA of the closes, not their EMA")
    ap.add_argument('--loose', type=float, default=0.0, help='a fall of this %% from the push\'s high counts as the pullback too, short of the basis (0 = off)')
    ap.add_argument('--min-price', type=float, default=0.5)
    ap.add_argument('--pess', action='store_true', help="the low of the buy's own one-minute candle counts as after the buy")
    ap.add_argument('--list', action='store_true')
    args = ap.parse_args()
    global PESS
    PESS = args.pess

    first_pop = {}
    for tk, ts, tf, weak, _price in csv.reader(open(args.pops)):
        t = datetime.datetime.fromtimestamp(int(ts), ET)                 # the New York day: the files' and the candles' own
        if weak != 'true' or t.date() >= datetime.date(2026, 12, 2):       # before 12-02 only a yellow POP's stock was saved
            key = (tk, t.date())
            first_pop[key] = min(t, first_pop.get(key, t))

    data = load(args.candles)
    own = {(os.path.basename(f)[:-5], datetime.date.fromisoformat(os.path.basename(os.path.dirname(f)))) for f in glob.glob(os.path.join(args.candles, '*', '*.json'))}
    data = {k: v for k, v in data.items() if k in own}
    regular = bk.regular_closes(args.candles)
    days = sorted({d for _, d in data})
    events, popped = [], []
    for (tk, day), rows in data.items():
        one = [r for r in rows if r['t'].date() == day]
        if not one or (tk, day) not in first_pop:
            continue
        popped.append((one, first_pop[(tk, day)]))
        bars = aggregate(rows, 3)
        basis, upper = band(bars, ema=not args.sma)
        idx = [i for i, b in enumerate(bars) if b['t'].date() == day]
        vwap, pv, v = [None] * len(bars), 0.0, 0.0
        for i in idx:
            b = bars[i]
            pv += (b['h'] + b['l'] + b['c']) / 3 * b['v']
            v += b['v']
            vwap[i] = pv / v if v > 0 else None
        pc = sh.prev_close(regular, tk, day, one)
        for e in breaks(bars, basis, upper, vwap, idx[0], idx[-1], args.tol, args.fail, args.wait, args.loose):
            b = bars[e['i']]
            if e['level'] < args.min_price or not 240 <= minute_of(b['t']) < 960:
                continue
            before = [x['v'] for x in bars[max(0, e['i'] - 5):e['i']]]
            before2 = [x['v'] for x in bars[max(0, e['i'] - 6):e['i'] - 1]]
            # the first push's strength (the operator, 2026-12-06, on SXTP: "their first move by bb upper row is too
            # weak. Proper moves is twg example, upper row candles also with higher volume"): the candles from the one
            # that first closed over the band to the one of the push's high
            p, top = e['push'], e['top']
            pushed, quiet = bars[p:top + 1], [x['v'] for x in bars[max(0, p - 20):p]]
            quiet_v = statistics.fmean(quiet) if quiet else 0.0
            events.append(dict(e, tk=tk, day=day, bars=bars, one=one, basis=basis, upper=upper, t=b['t'], seen=first_pop[(tk, day)],
                               push_run=(e['level'] / bars[p - 1]['c'] - 1) * 100 if p > 0 else None,
                               push_n=sum(1 for i in range(p, top + 1) if upper[i] is not None and bars[i]['c'] > upper[i]),
                               push_vx=max(x['v'] for x in pushed) / quiet_v if quiet_v > 0 else None,
                               push_usd=sum((x['h'] + x['l'] + x['c']) / 3 * x['v'] for x in pushed) / 1000,
                               pre_x=bars[e['i'] - 1]['v'] / statistics.fmean(before2) if before2 and statistics.fmean(before2) > 0 else None,
                               gain=None if pc is None else (e['level'] / pc - 1) * 100,
                               vol_x=b['v'] / statistics.fmean(before) if before and statistics.fmean(before) > 0 else None,
                               pull_pct=(e['level'] / e['low'] - 1) * 100, waited=e['i'] - e['touch']))

    def buy_at_level(e):
        """A buy stop at the level, limit 1% over it, from the candle that breaks it → (j, E) or None."""
        one, level = e['one'], e['level']
        start = e['bars'][e['i']]['t']
        for k, r in enumerate(one):
            if r['t'] < start:
                continue
            if r['t'] >= start + THREE:
                return None
            if r['h'] > level:
                E = max(level, r['o'])
                return (k, E) if E <= level * 1.01 else None
        return None

    def buy_at_close(e):
        """The first 3-minute close over the level on `--vol` times the five candles before it → the next 1m open."""
        bars, one = e['bars'], e['one']
        for i in range(e['i'], min(e['i'] + 10, len(bars))):
            b = bars[i]
            if b['t'].date() != e['day']:
                return None
            before = [x['v'] for x in bars[max(0, i - 5):i]]
            base = statistics.fmean(before) if before else 0.0
            if b['c'] > e['level'] and base > 0 and b['v'] >= args.vol * base:
                k = next((k for k, r in enumerate(one) if r['t'] >= b['t'] + THREE), None)
                if k is None or one[k]['o'] > e['level'] * 1.1:
                    return None                                       # no candle after it, or it ran 10% past the level already
                return k, one[k]['o']
            if b['c'] < e['basis'][i]:
                return None
        return None

    EXITS = (('+20% / -10% (the plan)', lambda e, E: (E * 0.9, E * 1.2)),
             ('+10% / -10%', lambda e, E: (E * 0.9, E * 1.1)),
             ('+10% / -5%', lambda e, E: (E * 0.95, E * 1.1)),
             ('+20%, stop 1% under the pullback\'s low', lambda e, E: (max(e['low'] * 0.99, E * 0.9), E * 1.2)),
             ('+10%, stop 1% under the pullback\'s low', lambda e, E: (max(e['low'] * 0.99, E * 0.9), E * 1.1)))

    def trades(buy, exit_, want=lambda e: True, per_day=None):
        """`per_day`: only the first N buys of a day (as the plan counts its trades)."""
        out, busy, n = [], {}, collections.Counter()
        got_all = []
        for e in events:
            got = buy(e) if want(e) else None
            # the buy's own minute must begin after the stock's first POP alert: before it the stock was not in hand
            if got is not None and e['one'][got[0]]['t'] >= e['seen']:
                got_all.append((e['one'][got[0]]['t'], e, got))
        for when, e, got in sorted(got_all, key=lambda x: x[0]):
            key = (e['tk'], e['day'])
            if (key in busy and when <= busy[key]) or (per_day and n[e['day']] >= per_day):
                continue
            n[e['day']] += 1
            j, E = got
            rule = exit_(e, E)
            if len(rule) == 2:
                pct, how, k = play(e['one'], j, E, rule[0], rule[1])
            else:                                                     # ('run', mode, floor): the target left open over the band
                pct, how, k = play_run(e['one'], j, E, e['bars'], e['basis'], e['upper'], rule[1], rule[2])
            busy[key] = e['one'][k]['t']
            out.append(dict(e, j=j, E=E, pct=pct, how=how, k=k))
        return out

    def line(label, trs):
        if not trs:
            return f"  {label:<50}{0:>6}"
        net = [3 * t['pct'] - ls.fees(dict(E=t['E'], pct=t['pct'], how=t['how'], quarter=False), 300, ls.fixed) for t in trs]
        per = [sum(x for x, t in zip(net, trs) if t['day'] == d) for d in days]
        return (f"  {label:<50}{len(trs):>6} {100 * sum(x > 0 for x in net) / len(net):>4.0f}% {statistics.fmean(t['pct'] for t in trs):>+6.1f}% "
                f"{sum(net):>+6.0f}$ {sum(sorted(net, reverse=True)[2:]):>+8.0f}$ {sum(x > 0 for x in per):>3}/{len(days)}   " + ' / '.join(f'{x:+.0f}' for x in per))

    head = f"  {'':<50}{'trades':>6} {'win':>5} {'avg':>7} {'net':>7} {'no best 2':>9} {'days +':>6}   " + ' / '.join(f'{d:%m-%d}' for d in days)
    per_day = collections.Counter(e['day'] for e in events)
    print(f"{len(data)} stock-days (their own day's files), {days[0]} → {days[-1]}; the band (20, 2, {'SMA' if args.sma else 'EMA'}) on 3-minute candles; "
          f"the pullback within {args.tol:g}% of the basis, off {args.fail:g}% under it or after {args.wait} candles")
    print(f"{len(events)} breaks after the stock's first POP alert, at ${args.min_price:g} and over ({', '.join(f'{d:%m-%d} {per_day[d]}' for d in days)}), "
          f"on {len({(e['tk'], e['day']) for e in events})} stock-days; {sum(e['to'] == 'vwap' for e in events)} of the pullbacks came down to the VWAP; "
          f"$300 a trade, net after commissions")
    for name, buy in (('BOUGHT AT THE LEVEL (a buy stop at the first push\'s high)', buy_at_level),
                      (f'BOUGHT AT THE CLOSE OVER THE LEVEL ON {args.vol:g}x VOLUME (the next minute\'s open)', buy_at_close)):
        print(f'\n{name}')
        print(head)
        for label, exit_ in EXITS:
            print(line(label, trades(buy, exit_)))

    plan = EXITS[0][1]
    print('\nLEFT TO RUN PAST +20% WHILE OVER THE UPPER BAND (bought at the level; the stop -10% until +20% trades)')
    print(head)
    print(line('as set: all sold at +20%', trades(buy_at_level, plan)))
    for mode, words in (('band', 'a 3m close under the upper band'), ('basis', 'a 3m close under the basis')):
        for floor in (0, 10, 15):
            got = trades(buy_at_level, lambda e, E, mode=mode, floor=floor: ('run', mode, floor))
            ran = [t for t in got if t['how'] in ('back to the floor', 'kept to the end') or t['how'].startswith('closed under')]
            sold = sum(t['how'] == 'take-profit' for t in got)
            more = (f"   [+20% traded on {len(ran) + sold}: {sold} sold there (not over the band), {len(ran)} kept: {statistics.fmean(t['pct'] for t in ran):+.1f}% a trade, "
                    f"best {max(t['pct'] for t in ran):+.0f}%, {sum(t['pct'] < 20 for t in ran)} ended under +20%]") if ran else ''
            print(line(f'kept till {words}, stop at +{floor}%', got) + more)

    print('\nTHE PLAN\'S SIZE: only the first buys of a day, at the level')
    print(head)
    for n_day in (5, 10):
        for label, exit_ in EXITS[:2]:
            print(line(f'the first {n_day} a day, {label}', trades(buy_at_level, exit_, per_day=n_day)))
    long_base = lambda n: (lambda e: e['waited'] >= n)
    for label, want in (('a pullback of 10 candles and more (30 min)', long_base(10)), ('a pullback of 16 and more (48 min)', long_base(16)),
                        ('a pullback of 16 and more, up 30%+ on the day', lambda e: e['waited'] >= 16 and e['gain'] is not None and e['gain'] >= 30)):
        print(line(f'{label}: every one', trades(buy_at_level, plan, want)))
        print(line(f'…the first 5 a day', trades(buy_at_level, plan, want, per_day=5)))
        print(line(f'…the first 5 a day, +10% / -10%', trades(buy_at_level, EXITS[1][1], want, per_day=5)))

    # Two controls, the plan's exit on both. What the pattern adds is the gap to them.
    #  A. every stock that popped, bought at a random minute after its first POP alert (04:00-16:00 New York): what
    #     holding these stocks is worth with no pattern at all;
    #  B. the pattern's own stocks, bought at a random minute 5 to 60 minutes AFTER the pattern's buy (a minute before
    #     it would be picked knowing that a break follows).
    base = trades(buy_at_level, plan)
    net_at = lambda one, m: (lambda E: (lambda r: 3 * r[0] - ls.fees(dict(E=E, pct=r[0], how=r[1], quarter=False), 300, ls.fixed))(play(one, m, E, E * 0.9, E * 1.2)))(one[m]['o'])
    rng, any_time, after = random.Random(11), [], []
    for one, seen in popped:
        ok = [m for m in range(len(one) - 1) if one[m]['t'] >= seen and 240 <= minute_of(one[m]['t']) < 960 and one[m]['o'] >= args.min_price]
        for m in (rng.sample(ok, min(10, len(ok))) if ok else []):
            any_time.append(net_at(one, m))
    for t in base:
        one, j = t['one'], t['j']
        ok = [m for m in range(j + 5, min(len(one) - 1, j + 61)) if one[m]['o'] >= args.min_price]
        for m in (rng.sample(ok, min(10, len(ok))) if ok else []):
            after.append(net_at(one, m))
    mine = [3 * t['pct'] - ls.fees(dict(E=t['E'], pct=t['pct'], how=t['how'], quarter=False), 300, ls.fixed) for t in base]
    show = lambda xs: f"{statistics.fmean(xs):+.2f}$ a trade, {100 * sum(x > 0 for x in xs) / len(xs):.0f}% in profit ({len(xs)} buys)" if xs else 'none'
    print(f"\n  the pattern's buys at the level, the plan's exit:                       {show(mine)}")
    print(f"  control A, any popped stock at a random minute after its first POP:   {show(any_time)}")
    print(f"  control B, the pattern's stocks 5 to 60 minutes after its buy:        {show(after)}")

    print('\nWHAT THE OPERATOR NAMES, on the buy at the level with the plan\'s exit')
    print(head)
    for label, want in (('up under 30% on the day at the break', lambda e: e['gain'] is not None and e['gain'] < 30),
                        ('up 30% to 100%', lambda e: e['gain'] is not None and 30 <= e['gain'] < 100),
                        ('up 100% and more (the day\'s top movers)', lambda e: e['gain'] is not None and e['gain'] >= 100),
                        ('the breaking candle under 1.5x the five before', lambda e: e['vol_x'] is not None and e['vol_x'] < 1.5),
                        ('…1.5x to 3x', lambda e: e['vol_x'] is not None and 1.5 <= e['vol_x'] < 3),
                        ('…3x and more', lambda e: e['vol_x'] is not None and e['vol_x'] >= 3),
                        ('the candle BEFORE the break under 1x the five before it', lambda e: e['pre_x'] is not None and e['pre_x'] < 1),
                        ('…1x to 2x (known before the buy)', lambda e: e['pre_x'] is not None and 1 <= e['pre_x'] < 2),
                        ('…2x and more', lambda e: e['pre_x'] is not None and e['pre_x'] >= 2),
                        ('the pullback 1 to 3 candles long', lambda e: e['waited'] <= 3),
                        ('…4 to 15 candles', lambda e: 4 <= e['waited'] <= 15),
                        ('…16 and more', lambda e: e['waited'] >= 16),
                        ('the level under 10% over the pullback\'s low', lambda e: e['pull_pct'] < 10),
                        ('…10% to 25% over it', lambda e: 10 <= e['pull_pct'] < 25),
                        ('…25% and more over it', lambda e: e['pull_pct'] >= 25),
                        ('04:00–09:30 New York', lambda e: minute_of(e['t']) < 570),
                        ('09:30–16:00 New York', lambda e: minute_of(e['t']) >= 570)):
        print(line(label, trades(buy_at_level, plan, want)))

    print('\nTHE FIRST PUSH\'S STRENGTH, on the buy at the level with the plan\'s exit (the candles from the first close over the band to the push\'s high)')
    print(head)
    has = lambda key: (lambda lo, hi: (lambda e: e[key] is not None and lo <= e[key] < hi))
    run_, vx, usd, n_ = has('push_run'), has('push_vx'), has('push_usd'), has('push_n')
    INF = float('inf')
    for label, want in (('the push under 5% (the close before it → its high)', run_(-INF, 5)),
                        ('…5% to 10%', run_(5, 10)),
                        ('…10% to 20%', run_(10, 20)),
                        ('…20% and more', run_(20, INF)),
                        ('its biggest candle under 2x the 20 candles before', vx(-INF, 2)),
                        ('…2x to 5x', vx(2, 5)),
                        ('…5x to 10x', vx(5, 10)),
                        ('…10x and more', vx(10, INF)),
                        ('under $20K traded in the push', usd(-INF, 20)),
                        ('…$20K to $100K', usd(20, 100)),
                        ('…$100K to $500K', usd(100, 500)),
                        ('…$500K and more', usd(500, INF)),
                        ('1 candle closed over the band in it', n_(1, 2)),
                        ('…2 candles', n_(2, 3)),
                        ('…3 and more', n_(3, INF)),
                        ('a push of 10%+ AND 5x+ volume', lambda e: e['push_run'] is not None and e['push_run'] >= 10 and e['push_vx'] is not None and e['push_vx'] >= 5),
                        ('…the rest', lambda e: not (e['push_run'] is not None and e['push_run'] >= 10 and e['push_vx'] is not None and e['push_vx'] >= 5)),
                        ('a push of 10%+ AND $100K+', lambda e: e['push_run'] is not None and e['push_run'] >= 10 and e['push_usd'] >= 100),
                        ('…the rest', lambda e: not (e['push_run'] is not None and e['push_run'] >= 10 and e['push_usd'] >= 100)),
                        ('a push of 5%+ AND 3x+ volume', lambda e: e['push_run'] is not None and e['push_run'] >= 5 and e['push_vx'] is not None and e['push_vx'] >= 3),
                        ('…the rest', lambda e: not (e['push_run'] is not None and e['push_run'] >= 5 and e['push_vx'] is not None and e['push_vx'] >= 3))):
        print(line(label, trades(buy_at_level, plan, want)))

    # What an alert for the eyes would send: every break is one, so the count is what a rule for "weak" is for.
    strong = lambda e: e['push_run'] is not None and e['push_run'] >= 10 and e['push_vx'] is not None and e['push_vx'] >= 5
    mover = lambda e: e['gain'] is not None and e['gain'] >= 20
    print('\nHOW MANY BREAKS (each would be an alert), and the buy at the level with the plan\'s exit on them')
    print(f"  {'':<58}{'breaks':>6} {'a day':>24} {'first 3 a stock':>16}   |" + head[52:])
    for label, want in (('every break', lambda e: True),
                        ('the push 10%+ on 5x+ volume', strong),
                        ('…and the stock up 20%+ on the day', lambda e: strong(e) and mover(e)),
                        ('…and the pullback 10 candles and more', lambda e: strong(e) and mover(e) and e['waited'] >= 10),
                        ('the stock up 20%+ on the day (any push)', mover),
                        ('the pullback 10 candles and more (any push)', lambda e: e['waited'] >= 10)):
        got = sorted((e for e in events if want(e)), key=lambda e: e['t'])
        per = collections.Counter(e['day'] for e in got)
        seen_n, capped = collections.Counter(), 0
        for e in got:
            seen_n[(e['tk'], e['day'])] += 1
            capped += seen_n[(e['tk'], e['day'])] <= 3
        print(f"  {label:<58}{len(got):>6} {' / '.join(str(per[d]) for d in days):>24} {capped:>16}   |" + line('', trades(buy_at_level, plan, want))[52:])

    if args.list:
        fmt = lambda t: t.astimezone(TASHKENT).strftime('%H:%M')
        print('\nthe buys at the level, the plan\'s exit (times Asia/Tashkent; the date is New York\'s)')
        for t in trades(buy_at_level, plan):
            bars = t['bars']
            gain = '   ?' if t['gain'] is None else f"{t['gain']:+4.0f}%"
            vx = '  ?' if t['vol_x'] is None else f"{t['vol_x']:4.1f}x"
            strength = f"{'?' if t['push_run'] is None else format(t['push_run'], '.0f')}% {'?' if t['push_vx'] is None else format(t['push_vx'], '.1f')}x ${t['push_usd']:.0f}K"
            print(f"  {t['day']:%m-%d} {t['tk']:<5} day {gain} | push {fmt(bars[t['push']]['t'])} ({strength}), its high {t['level']:<7.4g} at {fmt(bars[t['top']]['t'])}, back to the {t['to']:<5} {fmt(bars[t['touch']]['t'])}"
                  f" | bought {t['E']:<7.4g} at {fmt(t['one'][t['j']]['t'])} (candle vol {vx}) | {t['how']:<15} {t['pct']:+6.1f}% at {fmt(t['one'][t['k']]['t'])}")


if __name__ == '__main__':
    main()
