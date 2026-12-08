"""What on the helper's own days separates the POP trades that paid from the ones that did not?

The operator, 2026-12-08, after pop_real_replay.py showed the -15% stop and the "never worked" cut losing on the real
days: "I asked to find a way to improve current results, but what we got worse results at the end. I'm sure there is
way to improve it using current logs. Maybe, changing timeframe, or slighltly changing our rules or strategies".

The source is the helper's log, not the replica: every yellow POP alert it heard since the alert became a 3-minute one
(12-02), with the alert's own readings as the helper logged them (`auto_decision`: price, ran, vol x, the list's RVol,
the band's width and the close over it, the candle's body, its high, the spread), also the alerts it skipped; and its
saved one-minute candles. Each alert is played as the plan plays it, one thing changed at a time:

  the base    today's rules on every day: price from $0.50, pop from 12%, a list stock's RVol 1m from 12,000%, the
              spread to 5% where it was read, 04:00-16:00 New York, not a late alert; a buy stop 1% over the POP
              candle's high, limit 1% over that, 15 minutes; one trade a stock a day; all at +20%, stop -10%, kept
              past +20% while over the 3-minute band (stop to +10%, sold at a close under the band).

  1. WHAT THE FILTERS SKIP   each skipped group played as if taken: is the filter earning its keep?
  2. WHICH POPS              the base's trades split by each reading of the alert, and by the hour.
  3. THE BUY                 how far over the high, how long it waits, sent late.
  4. THE EXIT                the target, the stop, kept over the band or not, the kept trade's stop, the band's
                             timeframe (1 / 2 / 3 / 5 minutes) and line (upper / basis).
  5. HOW MANY A DAY          the first 3 / 5 / 8 / all.
  6. TOGETHER                the few things of 1-5 that stood out, alone and combined.

For each: the first five fills a day and every fill, $300 a trade, net after floor_study.py's commission estimate; by
day; and on how many of the days it was ahead of the base. Four days: a thing is worth a second look only when it is
ahead on both counts and on most days, and it has a reason.

Usage: python3 -I -B pop_real_scan.py <the helper's logs folder> [--pess] [--from 2026-12-02]
"""
import argparse
import collections
import datetime
import glob
import json
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import band_break_study as bb  # noqa: E402
import live_start_study as ls  # noqa: E402
from bk_tf_study import load, aggregate, ET  # noqa: E402

SLIP, PESS = 1.0, False
PASSED = {'placed', 'would_place', 'day_full', 'no_slot', 'no_cash'}
BASE_BUY = dict(over=1.0, wait=15, delay=0)
BASE_EXIT = dict(tp=20.0, sl=10.0, keep=True, floor=10.0, tf=3, mode='band')


def when(text):
    return datetime.datetime.fromisoformat(text.replace('Z', '+00:00')).astimezone(ET)


def start_of(t, minutes):
    m = t.hour * 60 + t.minute
    return t.replace(hour=m // minutes * minutes // 60, minute=m // minutes * minutes % 60, second=0, microsecond=0)


def buy(c, over=1.0, wait=15, delay=0):
    """The plan's buy: a stop `over`% over the POP candle's high, limit 1% over it, `wait` minutes from the alert, sent
    `delay` minutes after it → (the minute's index, the price) or None."""
    one, level = c['one'], c['high'] * (1 + over / 100)
    until = min(c['sent'] + datetime.timedelta(minutes=wait), c['sent'].replace(hour=16, minute=0))
    first = c['sent'] + datetime.timedelta(minutes=delay)
    for k in range(c['k0'], len(one)):
        if one[k]['t'] >= until:
            return None
        if one[k]['t'] < first:
            continue
        if one[k]['h'] >= level:
            px = max(level, one[k]['o'])
            return (k, px) if px <= level * 1.01 else None
    return None


def band_of(c, tf):
    if tf not in c['bands']:
        bars = aggregate(c['rows'], tf)
        basis, upper = bb.band(bars)
        c['bands'][tf] = (bars, basis, upper, {b['t']: i for i, b in enumerate(bars)})
    return c['bands'][tf]


def play(c, j, E, tp=20.0, sl=10.0, keep=True, floor=10.0, tf=3, mode='band'):
    """band_break_study.play_run with the band's timeframe a setting, and the plain exit when `keep` is off."""
    one = c['one']
    target, stop, keep_at = E * (1 + tp / 100), E * (1 - sl / 100), E * (1 + floor / 100)
    bars, basis, upper, index = band_of(c, tf)
    running = False
    for k in range(j, len(one)):
        r, o = one[k], one[k]['o']
        if not running:
            if r['l'] <= stop and (k > j or PESS or r['c'] <= stop):
                return (min(stop, o if k > j else stop) * (1 - SLIP / 100) / E - 1) * 100, 'stop'
            if r['h'] < target:
                continue
            at = max(target, o if k > j else target)
            b = index.get(start_of(r['t'], tf))
            before = b - 1 if b is not None else None
            band_at = upper[before] if keep and before is not None and before >= 0 else None
            if band_at is None or at <= band_at:
                return (at / E - 1) * 100, 'target'
            running = True
            if r['c'] <= keep_at:
                return (keep_at * (1 - SLIP / 100) / E - 1) * 100, 'kept'
        elif r['l'] <= keep_at:
            return (min(keep_at, o) * (1 - SLIP / 100) / E - 1) * 100, 'kept'
        if k + 1 < len(one) and start_of(one[k + 1]['t'], tf) != start_of(r['t'], tf):
            b = index.get(start_of(r['t'], tf))
            line = None if b is None else (upper[b] if mode == 'band' else basis[b])
            if line is not None and bars[b]['c'] < line:
                return (one[k + 1]['o'] * (1 - SLIP / 100) / E - 1) * 100, 'kept'
    return (one[-1]['c'] / E - 1) * 100, 'kept' if running else 'open'


def net_of(E, pct, how):
    return 3 * pct - ls.fees(dict(E=E, pct=pct, how='stop' if how == 'stop' else 'take-profit', quarter=False), 300, ls.fixed)


def by_todays_rules(a):
    """The helper's filters as they are set today, on the alert's own readings (any day)."""
    minute = a['sent'].hour * 60 + a['sent'].minute
    return (a['reason'] != 'late' and a['price'] >= 0.5 and a['ran'] is not None and a['ran'] >= 12
            and (not a['on_list'] or a['list_rv'] is None or a['list_rv'] >= 12000)
            and (a['spread'] is None or a['spread'] <= 5) and 240 <= minute < 960)


def trades(alerts, buy_kw, exit_kw, per_day):
    """One trade a stock a day, in the order of the fills; the first `per_day` a day (None: all)."""
    fills = []
    for a in alerts:
        f = buy(a, **buy_kw)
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
        pct, how = play(a, j, E, **exit_kw)
        out.append(dict(a=a, j=j, E=E, pct=pct, how=how, net=net_of(E, pct, how)))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs')
    ap.add_argument('--pess', action='store_true')
    ap.add_argument('--from', dest='start', default='2026-12-02')
    ap.add_argument('--to', dest='end', default='2099-01-01')
    args = ap.parse_args()
    global PESS
    PESS = args.pess
    start = datetime.date.fromisoformat(args.start)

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
            sent = when(e['alert_at'])
            if sent.date() < start or sent.date() > datetime.date.fromisoformat(args.end):
                continue
            alerts.append(dict(tk=e['ticker'], sent=sent.replace(second=0, microsecond=0), day=sent.date(), price=e.get('price') or 0, ran=e.get('ran_pct'),
                               vol_x=e.get('vol_x'), on_list=bool(e.get('on_list')), list_rv=e.get('list_rvol1'), bbw=e.get('bb_w'), bbo=e.get('bb_over'),
                               body=e.get('body_pct'), high=e.get('pop_high'), reason=e.get('reason'), spread=e.get('spread_pct')))
    data = load(os.path.join(args.logs, 'candles'))
    usable = []
    for a in alerts:
        rows = data.get((a['tk'], a['day']))
        if not rows:
            continue
        one = [r for r in rows if r['t'].date() == a['day']]
        if a['high'] is None:                                        # before script v56: the candle's high off the candles
            width = 3 if a['day'] >= datetime.date(2026, 12, 2) else 1   # (a 1-minute alert until 12-01)
            a['high'] = max((r['h'] for r in one if a['sent'] - datetime.timedelta(minutes=width) <= r['t'] < a['sent']), default=None)
        k0 = next((k for k, r in enumerate(one) if r['t'] >= a['sent']), None)
        if a['high'] is None or k0 is None:
            continue
        a.update(rows=rows, one=one, k0=k0, bands={})
        usable.append(a)
    days = sorted({a['day'] for a in usable})
    base_set = [a for a in usable if by_todays_rules(a)]
    print(f"the helper's logs from {start}: {len(alerts)} yellow POP alerts, {len(usable)} with candles, on {len(days)} days ({', '.join(f'{d:%m-%d}' for d in days)}); "
          f"{len(base_set)} pass today's rules ({sum(1 for a in usable if a['reason'] in PASSED)} passed the rules of their day)"
          f"{'; the buy minute counted against the stop' if PESS else ''}")

    def summary(trs):
        per = [sum(t['net'] for t in trs if t['a']['day'] == d) for d in days]
        return dict(n=len(trs), win=100 * sum(t['net'] > 0 for t in trs) / len(trs) if trs else 0, net=sum(t['net'] for t in trs), per=per)

    def both(al, buy_kw=BASE_BUY, exit_kw=BASE_EXIT, five=5):
        return summary(trades(al, buy_kw, exit_kw, five)), summary(trades(al, buy_kw, exit_kw, None))

    base5, base_all = both(base_set)
    head = (f"  {'':<46}{'five a day':>26}   {'every fill':>26}   {'by day, five a day':<30} {'days ahead':>10}")

    def row(name, s5, sa, mark=True):
        ahead5 = sum(x > y + 0.5 for x, y in zip(s5['per'], base5['per']))
        ahead_a = sum(x > y + 0.5 for x, y in zip(sa['per'], base_all['per']))
        star = ' *' if mark and s5['net'] > base5['net'] + 0.5 and sa['net'] > base_all['net'] + 0.5 and ahead5 + ahead_a >= len(days) + 1 else ''
        print(f"  {name:<46}{s5['n']:>4} {s5['win']:>3.0f}% {s5['net']:>+7.0f}$ ({s5['net'] - base5['net']:>+5.0f})   "
              f"{sa['n']:>4} {sa['win']:>3.0f}% {sa['net']:>+7.0f}$ ({sa['net'] - base_all['net']:>+5.0f})   "
              f"{' / '.join(f'{x:+.0f}' for x in s5['per']):<30} {ahead5}/{len(days)} {ahead_a}/{len(days)}{star}")

    print("\nTHE BASE: today's rules on every day" + ("" if not PESS else " (hard count)"))
    print(head)
    row('as set', base5, base_all, mark=False)
    was = [a for a in usable if a['reason'] in PASSED]
    row("(what passed the rules of its own day)", *both(was), mark=False)

    # ---- 1. what the filters skip
    print("\n1. WHAT THE FILTERS SKIP: each group played as if taken (every fill; one trade a stock a day)")
    groups = [
        ('price under $0.50', lambda a: a['price'] < 0.5),
        ('pop under 12% (10-12%)', lambda a: a['price'] >= 0.5 and a['ran'] is not None and a['ran'] < 12),
        ("a list stock's RVol 1m under 12,000%", lambda a: a['price'] >= 0.5 and (a['ran'] or 0) >= 12 and a['on_list'] and a['list_rv'] is not None and a['list_rv'] < 12000),
        ('spread over 5% (where read)', lambda a: a['spread'] is not None and a['spread'] > 5),
        ('a late alert', lambda a: a['reason'] == 'late'),
    ]
    print(f"  {'':<46}{'alerts':>7} {'trades':>7} {'win':>5} {'avg':>7} {'net':>8}   by day")
    for name, test in groups:
        al = [a for a in usable if test(a)]
        trs = trades(al, BASE_BUY, BASE_EXIT, None)
        s = summary(trs)
        avg = statistics.fmean(t['pct'] for t in trs) if trs else 0
        print(f"  {name:<46}{len(al):>7} {s['n']:>7} {s['win']:>4.0f}% {avg:>+6.1f}% {s['net']:>+7.0f}$   {' / '.join(f'{x:+.0f}' for x in s['per'])}")

    # ---- 2. which POPs
    print("\n2. WHICH POPS: the base's every fill, split by what the alert said (trades, in profit, average, net; by day)")
    every = trades(base_set, BASE_BUY, BASE_EXIT, None)
    for t in every:
        a = t['a']
        t['wait'] = (a['one'][t['j']]['t'] - a['sent']).total_seconds() / 60
        t['over_close'] = (t['E'] / a['price'] - 1) * 100
    minute = lambda t: t['a']['sent'].hour * 60 + t['a']['sent'].minute
    splits = [
        ('the hour (New York)', [('04:00-07:00', lambda t: minute(t) < 420), ('07:00-09:30', lambda t: 420 <= minute(t) < 570),
                                 ('09:30-11:00', lambda t: 570 <= minute(t) < 660), ('11:00-16:00', lambda t: minute(t) >= 660)]),
        ('the price', [('$0.50-1', lambda t: t['a']['price'] < 1), ('$1-2', lambda t: 1 <= t['a']['price'] < 2), ('$2-5', lambda t: 2 <= t['a']['price'] < 5),
                       ('$5 and over', lambda t: t['a']['price'] >= 5)]),
        ('the pop over its basis', [('12-15%', lambda t: t['a']['ran'] < 15), ('15-20%', lambda t: 15 <= t['a']['ran'] < 20), ('20% and over', lambda t: t['a']['ran'] >= 20)]),
        ('the volume against the 20 candles before', [('under 20x', lambda t: (t['a']['vol_x'] or 0) < 20), ('20-50x', lambda t: 20 <= (t['a']['vol_x'] or 0) < 50),
                                                      ('50x and over', lambda t: (t['a']['vol_x'] or 0) >= 50)]),
        ("the POP candle's body", [('red or flat', lambda t: t['a']['body'] is not None and t['a']['body'] <= 0), ('green, under 5%', lambda t: t['a']['body'] is not None and 0 < t['a']['body'] < 5),
                                   ('green, 5% and over', lambda t: t['a']['body'] is not None and t['a']['body'] >= 5)]),
        ('its close against the upper band', [('at or under it', lambda t: t['a']['bbo'] is not None and t['a']['bbo'] <= 0), ('over, under 3%', lambda t: t['a']['bbo'] is not None and 0 < t['a']['bbo'] < 3),
                                              ('over by 3% and more', lambda t: t['a']['bbo'] is not None and t['a']['bbo'] >= 3)]),
        ("the band's width before the pop", [('under 5%', lambda t: t['a']['bbw'] is not None and t['a']['bbw'] < 5), ('5-10%', lambda t: t['a']['bbw'] is not None and 5 <= t['a']['bbw'] < 10),
                                             ('10% and over', lambda t: t['a']['bbw'] is not None and t['a']['bbw'] >= 10)]),
        ('on the Momentum list', [('on it', lambda t: t['a']['on_list']), ('not on it', lambda t: not t['a']['on_list'])]),
        ('minutes from the alert to the fill', [('under 2', lambda t: t['wait'] < 2), ('2 to 5', lambda t: 2 <= t['wait'] < 6), ('6 and more', lambda t: t['wait'] >= 6)]),
        ("the buy over the alert's price", [('under 2%', lambda t: t['over_close'] < 2), ('2-5%', lambda t: 2 <= t['over_close'] < 5), ('5% and over', lambda t: t['over_close'] >= 5)]),
        ("the stock's POP of the day", [('its first', lambda t: t['a']['nth'] == 1), ('a later one', lambda t: t['a']['nth'] > 1)]),
    ]
    order = collections.defaultdict(int)
    for a in sorted(usable, key=lambda a: a['sent']):
        order[(a['tk'], a['day'])] += 1
        a['nth'] = order[(a['tk'], a['day'])]
    for title, parts in splits:
        print(f"  {title}")
        for name, test in parts:
            trs = [t for t in every if test(t)]
            if not trs:
                print(f"    {name:<28}{0:>4}")
                continue
            per = [sum(t['net'] for t in trs if t['a']['day'] == d) for d in days]
            stops = sum(t['how'] == 'stop' for t in trs)
            print(f"    {name:<28}{len(trs):>4} {100 * sum(t['net'] > 0 for t in trs) / len(trs):>4.0f}% {statistics.fmean(t['pct'] for t in trs):>+6.1f}% {sum(t['net'] for t in trs):>+7.0f}$"
                  f"   {stops:>2} stopped   {' / '.join(f'{x:+.0f}' for x in per)}")

    # ---- 3. the buy
    print("\n3. THE BUY (the base's alerts; ' *' = ahead on both counts and on most days)")
    print(head)
    for over in (0.0, 0.5, 2.0, 3.0, 5.0):
        row(f"the stop {over:g}% over the high (now 1%)", *both(base_set, dict(BASE_BUY, over=over)))
    for wait in (3, 6, 9, 30, 60):
        row(f"waits {wait} minutes (now 15)", *both(base_set, dict(BASE_BUY, wait=wait)))
    for delay in (1, 2, 3, 6):
        row(f"sent {delay} min after the alert", *both(base_set, dict(BASE_BUY, delay=delay)))

    # ---- 4. the exit
    print("\n4. THE EXIT")
    print(head)
    row('not kept over the band: all at +20%', *both(base_set, exit_kw=dict(BASE_EXIT, keep=False)))
    for tp in (10.0, 15.0, 25.0, 30.0, 40.0):
        row(f"target +{tp:g}% (kept over the band)", *both(base_set, exit_kw=dict(BASE_EXIT, tp=tp, floor=min(10.0, tp / 2))))
    for tp in (10.0, 15.0, 30.0):
        row(f"target +{tp:g}%, not kept", *both(base_set, exit_kw=dict(BASE_EXIT, tp=tp, keep=False)))
    for sl in (5.0, 7.0, 8.0, 12.0, 15.0):
        row(f"stop -{sl:g}% (now -10%)", *both(base_set, exit_kw=dict(BASE_EXIT, sl=sl)))
    for floor in (0.0, 5.0, 15.0):
        row(f"a kept trade's stop at +{floor:g}% (now +10%)", *both(base_set, exit_kw=dict(BASE_EXIT, floor=floor)))
    for tf in (1, 2, 5):
        row(f"the band on {tf}-minute candles (now 3)", *both(base_set, exit_kw=dict(BASE_EXIT, tf=tf)))
    for tf in (1, 2, 3, 5):
        row(f"sold at a close under the basis, {tf}-minute", *both(base_set, exit_kw=dict(BASE_EXIT, tf=tf, mode='basis')))

    # ---- 5. how many a day
    print("\n5. HOW MANY A DAY (the first fills of the day)")
    print(f"  {'':<46}{'trades':>7} {'win':>5} {'net':>8}   by day")
    for per in (2, 3, 4, 5, 6, 8, 10, None):
        s = summary(trades(base_set, BASE_BUY, BASE_EXIT, per))
        print(f"  {('the first ' + str(per)) if per else 'every fill':<46}{s['n']:>7} {s['win']:>4.0f}% {s['net']:>+7.0f}$   {' / '.join(f'{x:+.0f}' for x in s['per'])}")
    by_rank = collections.defaultdict(list)
    n = collections.Counter()
    for t in every:
        n[t['a']['day']] += 1
        by_rank[min(n[t['a']['day']], 11)].append(t)
    print("  by the fill's place in its day: " + ', '.join(f"{'11+' if k == 11 else k}: {sum(t['net'] for t in v):+.0f}$ ({len(v)})" for k, v in sorted(by_rank.items())))

    # ---- 6. together
    print("\n6. TOGETHER: what stood out in 1-5, alone and combined")
    print(head)
    mins = lambda a: a['sent'].hour * 60 + a['sent'].minute
    big = lambda a: a['ran'] >= 15
    plain = dict(BASE_EXIT, keep=False)
    two = dict(BASE_EXIT, tf=2)
    picks = [
        ('pop from 15% (now 12%)', [a for a in base_set if big(a)], BASE_EXIT),
        ('pop from 14%', [a for a in base_set if a['ran'] >= 14], BASE_EXIT),
        ('pop from 17%', [a for a in base_set if a['ran'] >= 17], BASE_EXIT),
        ('pop from 20%', [a for a in base_set if a['ran'] >= 20], BASE_EXIT),
        ('alerts 04:00-07:00 only', [a for a in base_set if mins(a) < 420], BASE_EXIT),
        ('alerts 04:00-09:30 only', [a for a in base_set if mins(a) < 570], BASE_EXIT),
        ('alerts 04:00-11:00 only', [a for a in base_set if mins(a) < 660], BASE_EXIT),
        ('not kept over the band', base_set, plain),
        ('the band on 2-minute candles', base_set, two),
        ('pop from 15%, not kept', [a for a in base_set if big(a)], plain),
        ('pop from 15%, the band on 2-minute candles', [a for a in base_set if big(a)], two),
        ('pop from 15%, 04:00-09:30', [a for a in base_set if big(a) and mins(a) < 570], BASE_EXIT),
        ('pop from 15%, 04:00-09:30, not kept', [a for a in base_set if big(a) and mins(a) < 570], plain),
        ('pop from 15%, 04:00-09:30, band 2-minute', [a for a in base_set if big(a) and mins(a) < 570], two),
        ('04:00-09:30, not kept', [a for a in base_set if mins(a) < 570], plain),
        ('with the price from $0 (now $0.50)', [a for a in usable if by_todays_rules(dict(a, price=max(a['price'], 0.5)))], BASE_EXIT),
        ('price from $0, pop from 15%', [a for a in usable if by_todays_rules(dict(a, price=max(a['price'], 0.5))) and big(a)], BASE_EXIT),
        ('price from $1', [a for a in base_set if a['price'] >= 1], BASE_EXIT),
    ]
    for name, al, ex in picks:
        row(name, *both(al, exit_kw=ex))
    print("\n  the trades of 'pop from 15%', five a day, as set (fill time Asia/Tashkent):")
    tash = datetime.timezone(datetime.timedelta(hours=5))
    for t in trades([a for a in base_set if big(a)], BASE_BUY, BASE_EXIT, 5):
        a = t['a']
        p2 = play(a, t['j'], t['E'], **plain)
        print(f"    {a['one'][t['j']]['t'].astimezone(tash):%m-%d %H:%M} {a['tk']:<6} pop {a['ran']:>5.1f}%  at {t['E']:>7.4g}  {t['pct']:>+6.1f}% {t['net']:>+7.2f}$ {t['how']:<7}"
              f"  | not kept: {p2[0]:>+6.1f}% {p2[1]}")


if __name__ == '__main__':
    main()
