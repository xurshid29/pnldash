"""Skipping a stock's first POP of the day and buying its later ones, the gray ones too, on the day's top gainers.

The operator, 2026-12-04, after the first paper day of the live plan: "what if we skip the first POP and get later POPs
even if they [gray], with the same current rules (also check volume information, such as vol, rvol, avg.vol, before
entering)? ... only top gainer if possible (maybe, A-, A, A+ setups)".

The script's POPs (pinesim.simulate_pop) on 3-minute candles built from the helper's TWS one-minute ones, yellow and gray
(a gray one failed the script's volume test), each numbered within its stock's day (1 = the stock's first POP of the day,
any colour). The helper's rule as set where the candles can show it: the pop 12% or more over its basis, $0.50 and over,
its alert 04:00-16:00 New York, one trade a stock a day; the buy a stop 1% over the POP candle's high (limit 1% over it,
15 minutes); the exit as set since 2026-12-04, all the shares at +20% and the stop left at -10% (1% slippage on a stop).
$300 a trade, net after research/ema-vwap/floor_study.py's commission estimate; "5 a day" counts by the fills.

What the stock was at the alert:
  grade, list   the server's Momentum grade and whether the stock was on the Momentum list, with its list RVol 1m: from the
                real POP and BACK alerts (--real, an export of tier_events: ticker, ts, stage, weak, grade, chg, on_screen,
                rv1, float_m, day_gain), the one nearest the replica's POP (from 20 minutes before to 3 after). The
                helper's own rule skips a list stock under 12,000% of RVol 1m; shown with and without it.
  day change    the last close before the alert against the day before's close, from the candles (pop_day_study.py).
  vol           the script's reading for the POP (`vol`): the largest volume of the POP candle and the two before it over
                the average of the 20 candles before those.
  rvol          the shares traded since 04:00 against the stock's average day of the 20 sessions before (Yahoo's daily
                volume).
  avg.vol       that average day in dollars (each day's volume x its close).

Usage: python3 -I -B pop_later_study.py <the helper's candles folder> --real <alerts.csv>
"""
import argparse
import bisect
import collections
import csv
import datetime
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import bk_close_study as bk  # noqa: E402
import bk_vwap_study as bv  # noqa: E402
import live_start_study as ls  # noqa: E402
import pop_break_study as pb  # noqa: E402
import pop_tf_study as pt  # noqa: E402
import session_high_study as sh  # noqa: E402
from bk_tf_study import load, aggregate, minute_of, ET, TZ  # noqa: E402
from pinesim import simulate_pop  # noqa: E402

SLIP = 1.0
A_GRADES = ('A+', 'A', 'A-')
MIN_LIST_RVOL = 12000


def fixed(one, j, E, tp=20.0, sl=10.0):
    """All the shares at +tp%, the stop at -sl% (never moved); bought on the way up inside candle j → (pct, how)."""
    target, stop = E * (1 + tp / 100), E * (1 - sl / 100)
    start = j
    if one[j]['o'] < E * 0.99999:
        start = j + 1
        if one[j]['h'] >= target:
            return tp, 'take-profit'
        if one[j]['c'] <= stop:
            return (stop * (1 - SLIP / 100) / E - 1) * 100, 'stop'
    for m in range(start, len(one)):
        o = one[m]['o']
        if one[m]['l'] <= stop:
            return (min(stop, o) * (1 - SLIP / 100) / E - 1) * 100, 'stop'
        if one[m]['h'] >= target:
            return (max(target, o) / E - 1) * 100, 'take-profit'
    return (one[-1]['c'] / E - 1) * 100, 'open at the end'


def real_readings(path):
    """(ticker, New York day) → the real alerts' readings in time order: (ts, grade, on the list, list RVol 1m, day gain)."""
    out = collections.defaultdict(list)
    num = lambda s: float(s) if s not in ('', None) else None
    for r in csv.DictReader(open(path)):
        ts = int(r['ts'])
        day = datetime.datetime.fromtimestamp(ts, ET).date()
        out[(r['ticker'], day)].append((ts, r['grade'] or None, r['on_screen'] == 'true', num(r['rv1']), num(r['day_gain'])))
    for rows in out.values():
        rows.sort()
    return out


def reading_at(rows, when):
    """The real alert nearest `when`, from 20 minutes before to 3 after → its readings, or None."""
    if not rows:
        return None
    ts = when.timestamp()
    k = bisect.bisect_right([r[0] for r in rows], ts + 180) - 1
    best = None
    for r in rows[max(0, k - 3):k + 1]:
        if ts - 1200 <= r[0] <= ts + 180 and (best is None or abs(r[0] - ts) < abs(best[0] - ts)):
            best = r
    return best


def pops(data, closes, real):
    """Every POP the rule's candle-side takes, yellow or gray, numbered within its stock's day, with what the stock was."""
    out = []
    for (tk, day), rows in data.items():
        bars = aggregate(rows, 3)
        index = {b['t']: i for i, b in enumerate(bars)}
        one = [r for r in rows if r['t'].date() == day]
        if not one:
            continue
        pc = sh.prev_close(closes, tk, day, one)
        daily = bv.daily(tk)
        past = [daily[d] for d in sorted(daily) if d < day][-20:]
        avg_sh = statistics.fmean(x[3] for x in past) if len(past) >= 5 else None
        avg_usd = statistics.fmean(x[3] * x[2] for x in past) if len(past) >= 5 else None
        n = 0
        for a in simulate_pop(bars, p=dict(len=15, up=10.0, tol=0.0, wait=20), back_at='touch', band=True, body=True):
            if a['kind'] != 'pop' or a['t'].date() != day:
                continue
            n += 1
            sent = a['t'] + datetime.timedelta(minutes=3)
            if a['ran_pct'] is None or a['ran_pct'] < 12 - 1e-9 or a['close'] < pt.MIN_PRICE:
                continue
            rng = next((r for r in pt.RANGES if r[0] <= minute_of(sent) < r[1]), None)
            k0 = next((k for k, r in enumerate(one) if r['t'] >= sent), None)
            if rng is None or k0 is None:
                continue
            before = [r for r in one if r['t'] < sent]
            shares = sum(r['v'] for r in before)
            got = reading_at(real.get((tk, day)), sent)
            i = index[a['t']]
            out.append(dict(
                tk=tk, day=day, sent=sent, rng=rng, one=one, k0=k0, close=a['close'], high=bars[i]['h'], weak=bool(a['weak']), n=n,
                vol_x=a.get('vol_x'), chg=None if pc is None or not before else (before[-1]['c'] / pc - 1) * 100,
                usd=sum(r['v'] * (r['h'] + r['l'] + r['c']) / 3 for r in before),
                rvol=shares / avg_sh if avg_sh else None, avg_usd=avg_usd,
                grade=None if got is None else got[1], on_list=None if got is None else got[2],
                list_rv1=None if got is None else got[3], day_gain=None if got is None else got[4], minutes=3))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('candles')
    ap.add_argument('--real', required=True)
    args = ap.parse_args()
    data, closes = load(args.candles), bk.regular_closes(args.candles)
    real = real_readings(args.real)
    pt.RANGES = ls.ONE
    cands = pops(data, closes, real)
    days = sorted({c['day'] for c in cands})
    for c in cands:
        f = pb.stop_buy(c, c['high'] * 1.01, 15)
        c['fill'] = f
    filled = sorted((c for c in cands if c['fill'] is not None), key=lambda c: (c['one'][c['fill'][0]]['t'], c['sent']))

    def trades(want, per_day=None):
        taken, n, out = set(), collections.Counter(), []
        for c in filled:
            key = (c['tk'], c['day'])
            if not want(c) or key in taken or (per_day and n[c['day']] >= per_day):
                continue
            taken.add(key)
            n[c['day']] += 1
            j, E = c['fill']
            pct, how = fixed(c['one'], j, E)
            out.append(dict(c, j=j, E=E, pct=pct, how=how))
        return out

    head = (f"  {'':<52}{'trades':>6} {'win':>5} {'avg':>7} {'net':>7} {'no best 2':>9} {'days +':>6}   " + ' / '.join(f'{d:%m-%d}' for d in days))

    def row(label, trs):
        if not trs:
            return f'  {label:<52}{0:>6}'
        net = [3 * t['pct'] - ls.fees(t, 300, ls.fixed) for t in trs]
        per = [sum(x for x, t in zip(net, trs) if t['day'] == d) for d in days]
        return (f"  {label:<52}{len(trs):>6} {100 * sum(x > 0 for x in net) / len(net):>4.0f}% {statistics.fmean(t['pct'] for t in trs):>+6.1f}% "
                f"{sum(net):>+6.0f}$ {sum(sorted(net, reverse=True)[2:]):>+8.0f}$ {sum(x > 0 for x in per):>3}/{len(days)}   "
                + ' / '.join(f'{x:+.0f}' for x in per))

    yellow = lambda c: not c['weak']
    later = lambda c: c['n'] >= 2
    a_grade = lambda c: c['grade'] in A_GRADES
    # the helper's own RVol rule: a list stock under 12,000% of RVol 1m is skipped; a stock off the list, or with no reading, is not
    rvol_ok = lambda c: not (c['on_list'] and c['list_rv1'] is not None and c['list_rv1'] < MIN_LIST_RVOL)

    print(f"{len(data)} stock-days, {days[0]} → {days[-1]}; {len(cands)} POPs the rule's candle side takes (yellow {sum(yellow(c) for c in cands)}, "
          f"gray {sum(c['weak'] for c in cands)}; a stock's first of the day {sum(c['n'] == 1 for c in cands)}, later {sum(later(c) for c in cands)}); "
          f"{len(filled)} buys would fill; a real alert's reading for {sum(c['on_list'] is not None for c in cands)}, grade A-/A/A+ at {sum(a_grade(c) for c in cands)}")
    print("$300 a trade, the buy 1% over the POP candle's high for 15 min, all at +20%, stop -10%, one trade a stock a day; net after commissions")

    for per_day, lab in ((None, 'EVERY FILL'), (5, '5 A DAY')):
        print(f'\n{lab}: which POPs')
        print(head)
        print(row('now: yellow POPs', trades(yellow, per_day)))
        print(row('now, with the list RVol rule (as the helper)', trades(lambda c: yellow(c) and rvol_ok(c), per_day)))
        print(row("a stock's first POP of the day only (any colour)", trades(lambda c: c['n'] == 1, per_day)))
        print(row('later POPs only, yellow', trades(lambda c: later(c) and yellow(c), per_day)))
        print(row('later POPs only, yellow or gray', trades(later, per_day)))
        print(row('later POPs only, gray', trades(lambda c: later(c) and c['weak'], per_day)))
        print(row('every POP, yellow or gray', trades(lambda c: True, per_day)))
        print(f'{lab}: later POPs (yellow or gray) on the top gainers')
        print(head)
        print(row('grade A-, A or A+ at the alert', trades(lambda c: later(c) and a_grade(c), per_day)))
        print(row('   … with the list RVol 1m rule (12,000%)', trades(lambda c: later(c) and a_grade(c) and rvol_ok(c), per_day)))
        print(row('grade A or A+', trades(lambda c: later(c) and c['grade'] in ('A+', 'A'), per_day)))
        print(row('on the Momentum list, any grade', trades(lambda c: later(c) and c['on_list'] is True, per_day)))
        print(row('on the list, grade B+ or lower', trades(lambda c: later(c) and c['on_list'] is True and not a_grade(c), per_day)))
        print(row('off the list', trades(lambda c: later(c) and c['on_list'] is False, per_day)))
        for g in (30, 50, 100):
            print(row(f'day change at the alert >= {g}% (candles)', trades(lambda c, g=g: later(c) and c['chg'] is not None and c['chg'] >= g, per_day)))
        print(f'{lab}: for comparison, the first POP on the same top gainers')
        print(head)
        print(row('first POP, grade A-, A or A+', trades(lambda c: c['n'] == 1 and a_grade(c), per_day)))
        print(row('yellow POPs (as now), grade A-, A or A+', trades(lambda c: yellow(c) and a_grade(c), per_day)))
        print(row('first POP, day change >= 30%', trades(lambda c: c['n'] == 1 and c['chg'] is not None and c['chg'] >= 30, per_day)))

    base = lambda c: later(c) and (a_grade(c) or (c['chg'] is not None and c['chg'] >= 30))
    pool = trades(base)
    print(f"\nLATER POPs ON TOP GAINERS (grade A-/A/A+ or day change >= 30%), every fill: {len(pool)} trades, by the volume at the alert")
    print(head)
    print(row('all', pool))

    def buckets(label, key, cuts, fmt):
        vals = [(t, key(t)) for t in pool]
        for lo, hi in cuts:
            print(row(f'{label} {fmt(lo)}–{fmt(hi) if hi < 1e17 else "…"}', [t for t, x in vals if x is not None and lo <= x < hi]))
        unknown = [t for t, x in vals if x is None]
        if unknown:
            print(row(f'{label} unknown', unknown))

    buckets('vol (the script\'s)', lambda t: t['vol_x'], ((0, 3), (3, 10), (10, 30), (30, 1e18)), lambda x: f'{x:g}x')
    buckets('list RVol 1m', lambda t: t['list_rv1'], ((0, 3000), (3000, 12000), (12000, 1e18)), lambda x: f'{x:g}%')
    buckets('rvol (shares so far / average day)', lambda t: t['rvol'], ((0, 1), (1, 3), (3, 10), (10, 1e18)), lambda x: f'{x:g}x')
    buckets('avg.vol (average day, $)', lambda t: t['avg_usd'], ((0, 0.5e6), (0.5e6, 2e6), (2e6, 10e6), (10e6, 1e18)), lambda x: f'{x / 1e6:g}M')
    buckets('dollars traded today', lambda t: t['usd'], ((0, 1e6), (1e6, 5e6), (5e6, 20e6), (20e6, 1e18)), lambda x: f'{x / 1e6:g}M')
    print(row('yellow', [t for t in pool if not t['weak']]))
    print(row('gray', [t for t in pool if t['weak']]))
    for lab, lo, hi in (('04:00-07:00 New York', 240, 420), ('07:00-09:30', 420, 570), ('09:30-16:00', 570, 960)):
        print(row(lab, [t for t in pool if lo <= minute_of(t['sent']) < hi]))

    clk = lambda x: x.astimezone(TZ).strftime('%H:%M')
    print('\n  those trades one by one (times Asia/Tashkent): POP number, colour, grade, day change, vol, list RVol 1m, rvol, average day $')
    f = lambda v, s: '  —  ' if v is None else s.format(v)
    for t in pool:
        print(f"    {t['day']:%m-%d} {t['tk']:<5} POP {clk(t['sent'])} #{t['n']} {'gray  ' if t['weak'] else 'yellow'} {t['grade'] or ' — ':<3} "
              f"day {f(t['chg'], '{:+5.0f}%')}  vol {f(t['vol_x'], '{:5.1f}x')}  listRV {f(t['list_rv1'], '{:7.0f}%')}  rvol {f(t['rvol'], '{:6.2f}x')}  "
              f"avg ${f(None if t['avg_usd'] is None else t['avg_usd'] / 1e6, '{:6.2f}M')}  bought {t['E']:.4g}  {t['how']:<15} {t['pct']:+6.1f}%")


if __name__ == '__main__':
    main()
