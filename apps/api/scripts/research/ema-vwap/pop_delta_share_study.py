"""The POP candle's own delta: does a breakout candle that was bought by 20% or more of its volume do better?

The operator, 2026-12-10, with rvol-delta.pine under 3-minute charts of NIVF, MYND and CODX: "any breakout whose delta
percentage is less than 20%, mostly fails" (the pane's third number on the breakout candle: its net as a share of its
volume; NIVF +25% and MYND +100% ran on, CODX +2% fell back).

Asked of every POP the helper passed that it kept 5-second candles for (logs/candles-5s/: an hour around the alert,
from five minutes before it). The POP candle is the alert's own candle (3 minutes from 12-02; 1 minute for most of
12-09). Its delta is the indicator's, with 5-second slices where the indicator has 1-second ones: each slice counts
whole as bought or sold by its close against the slice before it (rvol-delta.pine v4), and a single slice with more
than half of the candle's volume counts for neither side (v8).

What is counted for each POP:
  the plan      the buy 1% over the POP candle's high for 15 minutes, played by the seconds (pop_day_replay.py), then
                all at +20% or the stop at -10% on the minutes; $300 a trade, net.
  the price     from the alert's price (the POP candle's close): the highest high and the lowest low of the next 15
                minutes, where it stood 15 minutes on, and which came first, +10% or -10%.

THE CANDLE THE BUY FILLED IN (the operator, shown the first table: "but, its somehow helping to filter weak enters",
with a chart of NXL whose push candles were net sold and fell back). A hand trader reads the pane at the moment of
entering, not on the POP candle that is already over. So the same share is taken on the candle the plan's buy filled
in: as it stood at the fill's own slice (what could be read then) and for the whole candle (what the chart shows
afterwards), for the plan's replayed buys and for the paper account's real ones (the helper's `fill` lines; the result
is the real one, from its own sells).

EVERY BREAKOUT CANDLE (the operator's words were "any breakout", and their charts show candles pushing to a new high,
not only the POP's). In every saved hour of a 3-minute POP: a green 3-minute candle with six slices or more that closes
over every high before it in that hour (--back N: over the highs of the N candles before it), by its own net share;
from its close, the next 15 minutes (high, low, where it stood, whether it stood back under the level it broke) and
which came first in the rest of the hour, +5% or -5%. A stock's candle is counted once.

Usage: python3 -I -B pop_delta_share_study.py <the helper's logs folder> [--cut 20] [--back 0] [--list]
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
import pop_real_scan as ps  # noqa: E402
import pop_day_replay as dr  # noqa: E402
from bk_tf_study import ET  # noqa: E402

TASH = datetime.timezone(datetime.timedelta(hours=5))
PLAIN = dict(ps.BASE_EXIT, keep=False)
THREE_AGAIN = datetime.datetime(2026, 12, 9, 16, 52, tzinfo=datetime.timezone.utc)     # the 3-minute alert restored


def candle_minutes(at):
    """The alert's candle: 3 minutes from 12-02, but 1 minute on 12-09 until the 3-minute alert was restored."""
    if at.astimezone(ET).date() == datetime.date(2026, 12, 9) and at < THREE_AGAIN:
        return 1
    return 3


def share(ticks, t0, t1):
    """The delta of the slices in [t0, t1) as a share of their volume, % → (share, volume, slices), by v4's and v8's rules."""
    prev_c, prev_s = None, 0
    inside = []
    for t, o, h, l, c, v in ticks:
        if t >= t1:
            break
        s = (1 if c > prev_c else -1 if c < prev_c else 0) if prev_c is not None else 0
        if s == 0:
            s = 1 if c > o else -1 if c < o else prev_s
        if t >= t0:
            inside.append((s, v))
        prev_c, prev_s = c, s
    vol = sum(v for _, v in inside)
    if vol <= 0:
        return None, 0.0, 0
    big = max(inside, key=lambda x: x[1])
    cross = big if len(inside) > 1 and big[1] > 0.5 * vol else None
    return sum(s * v for s, v in inside if (s, v) is not cross) / vol * 100, vol, len(inside)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs')
    ap.add_argument('--cut', type=float, default=20.0)
    ap.add_argument('--list', action='store_true')
    ap.add_argument('--back', type=int, default=0, help='breakout candles: over the highs of this many candles before (0 = every candle of the hour)')
    args = ap.parse_args()
    decisions = {}
    for f in sorted(glob.glob(os.path.join(args.logs, '2026-*.jsonl'))):
        for line in open(f):
            if '"auto_decision"' not in line:
                continue
            e = json.loads(line)
            if e.get('stage', 'pop') != 'back' and e.get('alert_at') and e.get('pop_high'):
                decisions.setdefault((e['ticker'], e['alert_at'][:19]), e)
    rows, no_decision = [], 0
    for f in sorted(glob.glob(os.path.join(args.logs, 'candles-5s', '*', '*.json'))):
        d = json.load(open(f))
        e = decisions.get((d['ticker'], d['alert_at'][:19]))
        if e is None:
            no_decision += 1
            continue
        at = ps.when(d['alert_at'])
        tf = candle_minutes(at)
        ticks = [(t, o, h, l, c, v) for t, o, h, l, c, v, _ in d['candles'] if v > 0]
        end = int(at.timestamp()) // (tf * 60) * (tf * 60)
        sh, vol, n = share(ticks, end - tf * 60, end)
        if sh is None:
            continue
        a = dict(tk=d['ticker'], at=at, sent=at.replace(second=0, microsecond=0), day=at.astimezone(ET).date(), price=e.get('price') or 0, high=e['pop_high'])
        # the price after the alert
        later = [x for x in ticks if end <= x[0] < end + 15 * 60]
        if not later or a['price'] <= 0:
            continue
        hi, lo, c15 = max(x[2] for x in later), min(x[3] for x in later), later[-1][4]
        first = None
        for x in later:
            up, dn = x[2] >= a['price'] * 1.10, x[3] <= a['price'] * 0.90
            if up or dn:
                first = 'both' if up and dn else 'up' if up else 'down'
                break
        # the plan's trade
        what, t, px = dr.buy_by_seconds(a, ticks)
        trade = None
        entry = None
        if what == 'bought':
            c0 = int(t) // (tf * 60) * (tf * 60)
            entry = dict(live=share(ticks, c0, t + 5)[0], whole=share(ticks, c0, c0 + tf * 60)[0])
        if what == 'bought':
            mins = collections.OrderedDict()
            for tt, o, h, l, c, v, _ in d['candles']:
                m = mins.setdefault(tt // 60 * 60, dict(t=datetime.datetime.fromtimestamp(tt // 60 * 60, ET), o=o, h=h, l=l, c=c, v=0.0))
                m['h'], m['l'], m['c'] = max(m['h'], h), min(m['l'], l), c
                m['v'] += float(v)
            one = [mins[k] for k in sorted(mins)]
            when = datetime.datetime.fromtimestamp(t, ET)
            j = next((k for k, r in enumerate(one) if r['t'] <= when < r['t'] + datetime.timedelta(minutes=1)), None)
            if j is not None:
                a.update(rows=one, one=one, k0=0, bands={})
                pct, how = ps.play(a, j, px, **PLAIN)
                trade = dict(pct=pct, how=how, net=ps.net_of(px, pct, how))
        rows.append(dict(a=a, tf=tf, share=sh, vol=vol, n=n, hi=(hi / a['price'] - 1) * 100, lo=(lo / a['price'] - 1) * 100, c15=(c15 / a['price'] - 1) * 100,
                         first=first, what=what, trade=trade, reason=e.get('reason'), entry=entry, ticks=ticks, order_id=e.get('order_id')))
    print(f"{len(rows)} POPs the helper passed with 5-second candles ({no_decision} files without a decision line left out); "
          f"{sum(r['tf'] == 3 for r in rows)} on 3-minute candles, {sum(r['tf'] == 1 for r in rows)} on 1-minute ones (12-09)")

    def table(title, group, buckets):
        print(f"\n  {title}")
        print(f"  {'the POP candle net':<22}{'n':>4} | {'next 15 min: high':>18} {'low':>7} {'at 15m':>7} {'+10% first':>11} {'-10% first':>11} |"
              f" {'the plan: bought':>17} {'won':>5} {'net':>7} {'a trade':>8}")
        for name, test in buckets:
            g = [r for r in group if test(r['share'])]
            if not g:
                print(f"  {name:<22}{0:>4}")
                continue
            tr = [r['trade'] for r in g if r['trade']]
            won = sum(t['net'] > 0 for t in tr)
            print(f"  {name:<22}{len(g):>4} | {statistics.median(r['hi'] for r in g):>+17.1f}% {statistics.median(r['lo'] for r in g):>+6.1f}% {statistics.median(r['c15'] for r in g):>+6.1f}%"
                  f" {100 * sum(r['first'] == 'up' for r in g) / len(g):>10.0f}% {100 * sum(r['first'] == 'down' for r in g) / len(g):>10.0f}% |"
                  f" {len(tr):>17} {(f'{100 * won / len(tr):.0f}%' if tr else '-'):>5} {sum(t['net'] for t in tr):>+6.0f}$ {(sum(t['net'] for t in tr) / len(tr) if tr else 0):>+7.1f}$")

    cut = args.cut
    three = [r for r in rows if r['tf'] == 3]
    table(f"3-minute POPs, the operator's line ({cut:g}%)", three, [(f'under {cut:g}%', lambda s: s < cut), (f'{cut:g}% or more', lambda s: s >= cut)])
    table('3-minute POPs, finer', three, [('sold (under 0%)', lambda s: s < 0), ('0% to 20%', lambda s: 0 <= s < 20), ('20% to 40%', lambda s: 20 <= s < 40),
                                          ('40% to 70%', lambda s: 40 <= s < 70), ('70% or more', lambda s: s >= 70)])
    table('1-minute POPs (12-09)', [r for r in rows if r['tf'] == 1], [(f'under {cut:g}%', lambda s: s < cut), (f'{cut:g}% or more', lambda s: s >= cut)])
    days = sorted({r['a']['day'] for r in three})
    print('\n  3-minute POPs by day: the plan\'s net, under the line / at or over it')
    for dday in days:
        lo_ = [r['trade']['net'] for r in three if r['a']['day'] == dday and r['share'] < cut and r['trade']]
        hi_ = [r['trade']['net'] for r in three if r['a']['day'] == dday and r['share'] >= cut and r['trade']]
        print(f"    {dday:%m-%d}: under {len(lo_)} trades {sum(lo_):+.0f}$ | at or over {len(hi_)} trades {sum(hi_):+.0f}$")
    # ── the candle the buy filled in ──
    def by_entry(title, items):
        """items: (share at the fill, share of the whole candle, net $)."""
        print(f"\n  {title}")
        print(f"  {'':<34}{'n':>4} {'won':>5} {'net':>7} {'a trade':>8}")
        for label, key in (('as it stood at the fill', 0), ('the whole candle', 1)):
            for name, test in ((f'under {cut:g}%', lambda v: v < cut), (f'{cut:g}% or more', lambda v: v >= cut)):
                g = [x for x in items if x[key] is not None and test(x[key])]
                if g:
                    print(f"  {label + ': ' + name:<34}{len(g):>4} {100 * sum(x[2] > 0 for x in g) / len(g):>4.0f}% {sum(x[2] for x in g):>+6.0f}$ {sum(x[2] for x in g) / len(g):>+7.1f}$")
                else:
                    print(f"  {label + ': ' + name:<34}{0:>4}")

    sim = [(r['entry']['live'], r['entry']['whole'], r['trade']['net']) for r in rows if r['trade'] and r['entry'] and r['tf'] == 3]
    by_entry("the plan's replayed buys (3-minute POPs), by the net share of the candle the buy filled in", sim)
    # the paper account's own buys: the helper's fills
    fills = collections.defaultdict(list)
    for f in sorted(glob.glob(os.path.join(args.logs, '2026-*.jsonl'))):
        for line in open(f):
            if '"type":"fill"' not in line.replace(' ', ''):
                continue
            e = json.loads(line)
            fills[e['order_id']].append(e)
    real = []
    for r in rows:
        fs = fills.get(r['order_id']) if r['order_id'] is not None else None
        if not fs:
            continue
        buys = [x for x in fs if x.get('leg') == 'parent']
        sells = [x for x in fs if x.get('leg') != 'parent']
        bq, sq = sum(x['shares'] for x in buys), sum(x['shares'] for x in sells)
        if not buys or sq < bq * 0.99:
            continue
        cost, got = sum(x['shares'] * x['price'] for x in buys), sum(x['shares'] * x['price'] for x in sells)
        t = int(ps.when(buys[0]['t']).timestamp())
        c0 = t // (r['tf'] * 60) * (r['tf'] * 60)
        real.append(dict(r=r, live=share(r['ticks'], c0, t // 5 * 5 + 5)[0], whole=share(r['ticks'], c0, c0 + r['tf'] * 60)[0], pnl=got - cost, pct=(got / cost - 1) * 100, t=t))
    by_entry(f"the paper account's real buys ({len(real)} sold out, before commissions), by the same", [(x['live'], x['whole'], x['pnl']) for x in real])
    if args.list:
        print('\n  the real buys: day, time (Tashkent), stock, the candle\'s net at the fill / whole, the real result')
        for x in sorted(real, key=lambda x: x['t']):
            f2 = lambda v: '   n/a' if v is None else f'{v:>+5.0f}%'
            print(f"    {datetime.datetime.fromtimestamp(x['t'], TASH):%m-%d %H:%M:%S} {x['r']['a']['tk']:<6} {f2(x['live'])} / {f2(x['whole'])}   {x['pct']:>+6.1f}% {x['pnl']:>+7.2f}$")
    # ── every breakout candle of the saved hours ──
    TF, AHEAD = 180, 5
    seen, brk = set(), []
    for f in sorted(glob.glob(os.path.join(args.logs, 'candles-5s', '*', '*.json'))):
        d = json.load(open(f))
        at = ps.when(d['alert_at'])
        if candle_minutes(at) != 3 or not d['candles']:
            continue
        last = d['candles'][-1][0]
        ticks = [(t, o, h, l, c, v) for t, o, h, l, c, v, _ in d['candles'] if v > 0]
        cs = collections.OrderedDict()
        for t, o, h, l, c, v in ticks:
            m = cs.setdefault(t // TF * TF, [t // TF * TF, o, h, l, c, 0.0, 0])
            m[2], m[3], m[4] = max(m[2], h), min(m[3], l), c
            m[5] += v
            m[6] += 1
        cl = [cs[k] for k in sorted(cs)]
        for i in range(3, len(cl)):
            k, o, h, l, c, v, n = cl[i]
            top = max(x[2] for x in cl[(max(0, i - args.back) if args.back else 0):i])
            if not (c > o and c > top) or n < 6 or k + TF * (1 + AHEAD) > last + 5 or (d['ticker'], k) in seen:
                continue
            seen.add((d['ticker'], k))
            sh = share(ticks, k, k + TF)[0]
            later = [x for x in ticks if k + TF <= x[0] < k + TF * (1 + AHEAD)]
            if sh is None or not later:
                continue
            first = None
            for x in [x for x in ticks if x[0] >= k + TF]:
                up, dn = x[2] >= c * 1.05, x[3] <= c * 0.95
                if up or dn:
                    first = 'both' if up and dn else 'up' if up else 'down'
                    break
            p_top = max(x[2] for x in cl[(max(0, i - 1 - args.back) if args.back else 0):i - 1]) if i > 3 else None
            run = p_top is not None and cl[i - 1][4] > cl[i - 1][1] and cl[i - 1][4] > p_top
            brk.append(dict(tk=d['ticker'], k=k, share=sh, run=run, hi=(max(x[2] for x in later) / c - 1) * 100, lo=(min(x[3] for x in later) / c - 1) * 100,
                            c15=(later[-1][4] / c - 1) * 100, under=later[-1][4] < top, first=first, day=at.astimezone(ET).date()))

    def brk_table(title, group, buckets):
        print(f"\n  {title}")
        print(f"  {'the candle net':<18}{'n':>4} | {'next 15 min: high':>18} {'low':>7} {'at 15m':>7} {'higher 15m on':>14} {'back under the level':>21} | {'+5% first':>10} {'-5% first':>10}")
        for name, test in buckets:
            g = [r for r in group if test(r['share'])]
            if not g:
                print(f"  {name:<18}{0:>4}")
                continue
            print(f"  {name:<18}{len(g):>4} | {statistics.median(r['hi'] for r in g):>+17.1f}% {statistics.median(r['lo'] for r in g):>+6.1f}% {statistics.median(r['c15'] for r in g):>+6.1f}%"
                  f" {100 * sum(r['c15'] > 0 for r in g) / len(g):>13.0f}% {100 * sum(r['under'] for r in g) / len(g):>20.0f}% |"
                  f" {100 * sum(r['first'] == 'up' for r in g) / len(g):>9.0f}% {100 * sum(r['first'] == 'down' for r in g) / len(g):>9.0f}%")

    two = [(f'under {cut:g}%', lambda s: s < cut), (f'{cut:g}% or more', lambda s: s >= cut)]
    fine = [('sold (under 0%)', lambda s: s < 0), ('0% to 20%', lambda s: 0 <= s < 20), ('20% to 40%', lambda s: 20 <= s < 40), ('40% or more', lambda s: s >= 40)]
    print(f"\n  EVERY BREAKOUT CANDLE of the saved hours: a green 3-minute candle that closes over {'every high before it in its hour' if not args.back else f'the highs of the {args.back} candles before it'}\n"
          f"  ({len(brk)} candles in {len({(r['tk'], r['day']) for r in brk})} stock-days; from the candle's close)")
    brk_table('all of them', brk, two)
    brk_table('all of them, finer', brk, fine)
    brk_table('the first of a run only (the candle before was not one)', [r for r in brk if not r['run']], two)
    bdays = sorted({r['day'] for r in brk})
    print('\n  by day: candles and how many stood higher 15 minutes on, under the line / at or over it')
    for dday in bdays:
        lo_ = [r for r in brk if r['day'] == dday and r['share'] < cut]
        hi_ = [r for r in brk if r['day'] == dday and r['share'] >= cut]
        pc = lambda g: f"{100 * sum(r['c15'] > 0 for r in g) / len(g):.0f}%" if g else '-'
        print(f"    {dday:%m-%d}: under {len(lo_):>3} candles {pc(lo_):>4} | at or over {len(hi_):>3} candles {pc(hi_):>4}")
    if args.list:
        print('\n  every POP: day, time (Tashkent), stock, candle, its net share, slices, the next 15 minutes, the plan')
        for r in sorted(rows, key=lambda r: r['a']['at']):
            t = r['trade']
            print(f"    {r['a']['at'].astimezone(TASH):%m-%d %H:%M} {r['a']['tk']:<6} {r['tf']}m {r['share']:>+6.0f}% {r['n']:>3} sl | high {r['hi']:>+6.1f}% low {r['lo']:>+6.1f}% at15 {r['c15']:>+6.1f}% | "
                  + (f"{t['how']} {t['pct']:+.1f}% {t['net']:+.0f}$" if t else r['what']))


if __name__ == '__main__':
    main()
