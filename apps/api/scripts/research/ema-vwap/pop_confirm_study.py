"""A POP's breakout that fails in a minute or two: does making it prove itself first keep us out of those?

The operator, 2026-12-08, after a paper day of five trades all over within four minutes of the buy (RIME kept and back
to its raised stop, FGL / AURE / JZ / SPRC stopped): "working with first POP seems very dangerous. We need to find
better way avoiding such fake breakouts".

The helper's own days (pop_real_scan.py's alerts: every yellow POP it heard that passes today's rules, on its saved
one-minute candles). The level is the plan's trigger, 1% over the POP candle's high; the alert's 15 minutes are the
window. Each row is another way in; the exit is the plan's as set (all at +20%, stop -10% of the buy, kept over the
2-minute band):

  as set            a buy stop at the level, limit 1% over: bought the moment the level trades.
  close over        a one-minute candle must CLOSE at or over the level; bought at the next minute's open (no dearer
                    than `cap`% over the level, else passed).
  two closes        two one-minute closes running at or over the level.
  3m close over     a 3-minute candle (on the clock) closes at or over the level; the next minute's open.
  retest            the level trades (the breakout), then a limit at the level waits for the price to come back to it.
  retest, held      ... comes back to the level (a low at or under it) and a later minute closes over it again; the
                    next open.
  second high       after the breakout a minute closes under the level, then the price trades over the breakout's own
                    high: a buy stop there.
  not far           as set, but only when the level is no more than X% over the alert's price (the POP candle's close).
  slow only         as set, but only when the level first trades N minutes or more after the alert's minute.

For each: the first five fills a day and every fill, $300 a trade, net after floor_study.py's commission estimate, by
day, and the hard count (the buy minute's low against the stop) in brackets.

Usage: python3 -I -B pop_confirm_study.py <the helper's logs folder> [--from 2026-11-30] [--to 2026-12-07] [--list <name>]
"""
import argparse
import collections
import datetime
import glob
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import pop_real_scan as ps  # noqa: E402
from bk_tf_study import load, ET  # noqa: E402

EXIT = dict(ps.BASE_EXIT, tf=2)
TASH = datetime.timezone(datetime.timedelta(hours=5))


def window(c):
    """→ (the level, the indexes of the one-minute candles of the alert's 15 minutes)."""
    one, level = c['one'], c['high'] * 1.01
    until = min(c['sent'] + datetime.timedelta(minutes=15), c['sent'].replace(hour=16, minute=0))
    ks = [k for k in range(c['k0'], len(one)) if one[k]['t'] < until]
    return level, ks


def as_set(c):
    return ps.buy(c)


def close_over(n=1, cap=3.0):
    def buy(c):
        level, ks = window(c)
        one, run = c['one'], 0
        for k in ks:
            run = run + 1 if one[k]['c'] >= level else 0
            if run >= n and k + 1 < len(one):
                px = one[k + 1]['o']
                return (k + 1, px) if cap is None or px <= level * (1 + cap / 100) else None
        return None
    return buy


def close_over_3m(cap=3.0):
    def buy(c):
        level, ks = window(c)
        one = c['one']
        for k in ks:
            last_of_3 = k + 1 >= len(one) or ps.start_of(one[k + 1]['t'], 3) != ps.start_of(one[k]['t'], 3)
            if last_of_3 and one[k]['c'] >= level and k + 1 < len(one):
                px = one[k + 1]['o']
                return (k + 1, px) if cap is None or px <= level * (1 + cap / 100) else None
        return None
    return buy


def retest(held=False, cap=3.0):
    def buy(c):
        level, ks = window(c)
        one, broke, back = c['one'], None, False
        for k in ks:
            r = one[k]
            if broke is None:
                if r['h'] >= level:
                    broke = k
                continue
            if not held:
                if r['l'] <= level:                                  # a limit at the level, resting since the breakout
                    return k, min(level, r['o'])
                continue
            if r['l'] <= level:
                back = True
            if back and r['c'] >= level and k + 1 < len(one):
                px = one[k + 1]['o']
                return (k + 1, px) if px <= level * (1 + cap / 100) else None
        return None
    return buy


def second_high(c):
    level, ks = window(c)
    one, top, under = c['one'], None, False
    for k in ks:
        r = one[k]
        if top is None:
            if r['h'] >= level:
                top = r['h']
                under = r['c'] < level
            continue
        if not under:
            top = max(top, r['h'])
            under = r['c'] < level
            continue
        if r['h'] > top:
            px = max(top, r['o'])
            return (k, px) if px <= top * 1.01 else None
    return None


def not_far(pct):
    return lambda c: ps.buy(c) if c['high'] * 1.01 <= c['price'] * (1 + pct / 100) else None


def slow_only(minutes):
    def buy(c):
        f = ps.buy(c)
        return f if f is not None and f[0] - c['k0'] >= minutes else None
    return buy


WAYS = [
    ('as set: bought as the level trades', as_set),
    ('a 1m close over the level, next open (to +1%)', close_over(1, 1.0)),
    ('a 1m close over the level, next open (to +3%)', close_over(1, 3.0)),
    ('a 1m close over the level, next open (any)', close_over(1, None)),
    ('two 1m closes over the level (to +3%)', close_over(2, 3.0)),
    ('two 1m closes over the level (any)', close_over(2, None)),
    ('a 3m close over the level (to +3%)', close_over_3m(3.0)),
    ('a 3m close over the level (any)', close_over_3m(None)),
    ('retest: a limit at the level after it broke', retest()),
    ('retest held: back to it, then a close over', retest(True)),
    ('second high: under the level, then a new high', second_high),
    ('not far: the level within 3% of the alert', not_far(3)),
    ('not far: within 5%', not_far(5)),
    ('not far: within 8%', not_far(8)),
    ('slow only: the level trades 1+ min after', slow_only(1)),
    ('slow only: 2+ min after', slow_only(2)),
]


def trades(alerts, way, per_day):
    fills = []
    for a in alerts:
        f = way(a)
        if f is not None:
            fills.append((a['one'][f[0]]['t'], a['sent'], a, f))
    fills.sort(key=lambda x: (x[0], x[1]))
    taken, n, out = set(), collections.Counter(), []
    for _, _, a, (j, E) in fills:
        key = (a['tk'], a['day'])
        if key in taken or (per_day and n[a['day']] >= per_day):
            continue
        taken.add(key)
        n[a['day']] += 1
        pct, how = ps.play(a, j, E, **EXIT)
        out.append(dict(a=a, j=j, E=E, pct=pct, how=how, net=ps.net_of(E, pct, how)))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs')
    ap.add_argument('--from', dest='start', default='2026-11-30')
    ap.add_argument('--to', dest='end', default='2026-12-07')
    ap.add_argument('--list', default='')
    args = ap.parse_args()
    start, end = datetime.date.fromisoformat(args.start), datetime.date.fromisoformat(args.end)

    alerts, seen = [], set()
    for f in sorted(glob.glob(os.path.join(args.logs, '*.jsonl'))):
        for line in open(f):
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if e.get('type') != 'auto_decision' or e.get('stage', 'pop') == 'back' or not e.get('alert_at') or e.get('alert_id') in seen:
                continue
            seen.add(e.get('alert_id'))
            sent = ps.when(e['alert_at'])
            if not start <= sent.date() <= end:
                continue
            alerts.append(dict(tk=e['ticker'], sent=sent.replace(second=0, microsecond=0), day=sent.date(), price=e.get('price') or 0, ran=e.get('ran_pct'),
                               on_list=bool(e.get('on_list')), list_rv=e.get('list_rvol1'), high=e.get('pop_high'), reason=e.get('reason'), spread=e.get('spread_pct')))
    data = load(os.path.join(args.logs, 'candles'))
    base = []
    for a in alerts:
        rows = data.get((a['tk'], a['day']))
        if not rows:
            continue
        one = [r for r in rows if r['t'].date() == a['day']]
        if a['high'] is None:
            width = 3 if a['day'] >= datetime.date(2026, 12, 2) else 1
            a['high'] = max((r['h'] for r in one if a['sent'] - datetime.timedelta(minutes=width) <= r['t'] < a['sent']), default=None)
        k0 = next((k for k, r in enumerate(one) if r['t'] >= a['sent']), None)
        if a['high'] is None or k0 is None:
            continue
        a.update(rows=rows, one=one, k0=k0, bands={})
        if ps.by_todays_rules(a):
            base.append(a)
    days = sorted({a['day'] for a in base})
    print(f"the helper's logs, {days[0]:%m-%d} → {days[-1]:%m-%d}: {len(base)} yellow POP alerts that pass today's rules; the exit as set (the 2-minute band); $300 a trade, net")
    print(f"  {'':<48}{'five a day':>30}   {'every fill':>30}   by day, five a day")

    def cell(way, per):
        ps.PESS = False
        trs = trades(base, way, per)
        ps.PESS = True
        hard = sum(t['net'] for t in trades(base, way, per))
        ps.PESS = False
        n = len(trs)
        stops = sum(t['how'] == 'stop' for t in trs)
        return trs, f"{n:>3} {100 * sum(t['net'] > 0 for t in trs) / n if n else 0:>3.0f}% {stops:>2} st {sum(t['net'] for t in trs):>+6.0f}$ ({hard:>+5.0f})"

    for name, way in WAYS:
        t5, c5 = cell(way, 5)
        _, ca = cell(way, None)
        per = [sum(t['net'] for t in t5 if t['a']['day'] == d) for d in days]
        print(f"  {name:<48}{c5:>30}   {ca:>30}   {' / '.join(f'{x:+.0f}' for x in per)}")
        if args.list and name.startswith(args.list):
            for t in t5:
                a = t['a']
                print(f"      {a['one'][t['j']]['t'].astimezone(TASH):%m-%d %H:%M} {a['tk']:<6} alert {a['price']:>7.4g} level {a['high'] * 1.01:>7.4g} bought {t['E']:>7.4g}  {t['pct']:>+6.1f}% {t['net']:>+7.2f}$ {t['how']}")


if __name__ == '__main__':
    main()
