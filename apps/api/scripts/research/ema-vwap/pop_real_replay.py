"""The helper's own days, replayed under two exits: as it is set, and as the operator asked to build it.

The operator, 2026-12-08, after pop_early_exit_study.py's scan: "yes, lets build it. Also, can you measure POPs applied
this new rule and runOverBand enable, with real 5 days logs, to see what is the current result and what would be the
result with these new rules?"

Not the replica of the script: the helper's log is the source. Its `auto_decision` lines say which POP alerts it passed
(with the alert's own time and the POP candle's high, `pop_high`, since script v56), its `fill` lines say what it
really bought and sold, and its saved one-minute candles (`logs/candles/`) say what the price did.

  as set      stop -10%; all at +20%, or kept past it while over the band (auto.runOverBand: the stop to +10%, sold at a
              3-minute close under the band)
  the new     stop -15%; besides it, sold at the next one-minute open when a 3-minute candle closes 3% under the buy and
              the trade has never been 3% over it ("never worked"); the +20% and the band as set

  1. THE REAL TRADES   every buy the helper really filled: what it made in fact (its own fills), and that same buy, from
                       its real price and minute, replayed under the two exits. Where the day ran with today's exit
                       the first replay should say what really happened: the check of the replay itself.
  2. EVERY POP PASSED  every POP the helper placed or would have placed (also the ones only a full day stopped), from
                       12-02 on (the alert's candles are 3-minute ones since then): the plan's buy (a stop 1% over the
                       POP candle's high, limit 1% over that, 15 minutes), one trade a stock a day, the first five
                       fills a day, and every fill; $300 a trade, net after floor_study.py's commission estimate.

`--pess`: the low of the buy's own minute counts against the stop.

Usage: python3 -I -B pop_real_replay.py <the helper's logs folder> [--pess]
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
import pop_break_study as pb  # noqa: E402
import pop_early_exit_study as ee  # noqa: E402
from bk_tf_study import load, aggregate, ET  # noqa: E402

PASSED = {'placed', 'would_place', 'day_full', 'no_slot', 'no_cash'}
TASHKENT = datetime.timezone(datetime.timedelta(hours=5))
RNG = ls.ONE[0]
FIRST_AUTO = datetime.date(2026, 12, 3)                               # the automation's first buys on paper
NEVER_WORKED = ee.on_3m(ee.never_worked(3, 3))


def when(text):
    return datetime.datetime.fromisoformat(text.replace('Z', '+00:00')).astimezone(ET)


def exit_of(c, stop, cut):
    """The trade under the helper's exit with this stop (% under the buy), with or without the cut → (pct, how)."""
    ee.SL = stop
    rule = NEVER_WORKED if cut else None
    pct, how = ee.play(c, rule)
    if how == 'early':
        return pct, 'cut'
    if 'band' not in c:
        c['band'] = bb.band(c['bars'])
    return bb.play_run(c['one'], c['j'], c['E'], c['bars'], c['band'][0], c['band'][1], 'band', 10, tp=ee.TP, sl=stop)[:2]


def net_of(c, pct, how):
    return 3 * pct - ls.fees(dict(E=c['E'], pct=pct, how='stop' if how == 'stop' else 'take-profit', quarter=False), 300, ls.fixed)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs')
    ap.add_argument('--pess', action='store_true')
    ap.add_argument('--list', action='store_true', help='every trade of part 2, under the two exits')
    args = ap.parse_args()
    ee.PESS = bb.PESS = args.pess
    bb.SLIP = ee.SLIP

    decisions, fills = [], collections.defaultdict(lambda: dict(buys=[], sells=[]))
    seen = set()
    for f in sorted(glob.glob(os.path.join(args.logs, '*.jsonl'))):
        for line in open(f):
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if e.get('type') == 'auto_decision' and e.get('reason') in PASSED and e.get('alert_at') and e.get('alert_id') not in seen:
                seen.add(e.get('alert_id'))
                decisions.append(e)
            elif e.get('type') == 'fill' and e.get('order_id') is not None:
                side = 'buys' if e.get('leg') == 'parent' else 'sells'
                fills[e['order_id']][side].append((when(e['t']), e['shares'], e['price'], e.get('ticker'), e.get('leg')))
    data = load(os.path.join(args.logs, 'candles'))

    def candidate(ticker, sent, high):
        """One POP as the studies' exits want it, on the helper's candles; None when there are none for that day."""
        rows = data.get((ticker, sent.date()))
        if not rows:
            return None
        one = [r for r in rows if r['t'].date() == sent.date()]
        end = sent.replace(second=0, microsecond=0)
        if high is None:                                             # before script v56: the candle's high off the candles
            high = max((r['h'] for r in one if end - datetime.timedelta(minutes=3) <= r['t'] < end), default=None)
        k0 = next((k for k, r in enumerate(one) if r['t'] >= end), None)
        if high is None or k0 is None:
            return None
        bars = aggregate(rows, 3)
        return dict(tk=ticker, day=sent.date(), sent=end, rng=RNG, one=one, k0=k0, high=high, bars=bars, index={b['t']: i for i, b in enumerate(bars)})

    print(f"the helper's logs: {len(decisions)} POPs passed, {sum(1 for v in fills.values() if v['buys'])} real buys; one-minute candles of {len(data)} stock-days"
          f"{'; the buy minute\'s low counted' if args.pess else ''}")

    # ---- 1. the real trades
    print("\n1. THE REAL TRADES: what each made in fact, and the same buy (its real price and minute) under the two exits; times Asia/Tashkent")
    print(f"  {'':<34}{'bought':>9} {'in fact':>20}   {'as set (-10%, band)':>26}   {'the new (-15%, cut, band)':>28}")
    real, by_day = [], collections.defaultdict(lambda: [0.0, 0.0, 0.0])
    for order_id, v in sorted(fills.items(), key=lambda kv: kv[1]['buys'][0][0] if kv[1]['buys'] else datetime.datetime.max.replace(tzinfo=ET)):
        if not v['buys'] or v['buys'][0][0].date() < FIRST_AUTO:
            continue                                                 # before it: the operator's own clicks
        t0, tk = v['buys'][0][0], v['buys'][0][3]
        shares = sum(x[1] for x in v['buys'])
        cost = sum(x[1] * x[2] for x in v['buys']) / shares
        sold = sum(x[1] for x in v['sells'])
        got = sum(x[1] * x[2] for x in v['sells']) / sold if sold else None
        fact = None if got is None or sold < shares else (got / cost - 1) * 100
        d = next((e for e in decisions if e.get('order_id') == order_id), None)
        c = candidate(tk, when(d['alert_at']) if d else t0, d.get('pop_high') if d else cost / 1.01)
        line = f"  {t0.astimezone(TASHKENT):%m-%d %H:%M} {tk:<6}{'':<15}{cost:>9.4g} "
        line += f"{'still open' if fact is None else f'{fact:+6.1f}% {3 * fact:+7.2f}$':>20}"
        if c is None:
            print(line + '   (no candles)')
            continue
        j = max((k for k, r in enumerate(c['one']) if r['t'] <= t0), default=None)
        if j is None:
            print(line + '   (the buy is not in the candles)')
            continue
        c.update(j=j, E=cost)
        a, b = exit_of(c, 10.0, False), exit_of(c, 15.0, True)
        print(line + f"   {a[0]:+6.1f}% {3 * a[0]:+7.2f}$ {a[1]:<10.10}   {b[0]:+6.1f}% {3 * b[0]:+7.2f}$ {b[1]:<10.10}")
        if fact is not None:
            real.append((t0.date(), fact, a[0], b[0]))
            for i, x in enumerate((fact, a[0], b[0])):
                by_day[t0.date()][i] += 3 * x
    for day in sorted(by_day):
        f_, a_, b_ = by_day[day]
        print(f"  {day:%m-%d} {'(the day, $300 a trade, before commissions)':<49}{f_:>+13.2f}$   {a_:>+15.2f}$              {b_:>+15.2f}$")
    if real:
        print(f"  {'all ' + str(len(real)) + ' closed trades':<55}{sum(3 * r[1] for r in real):>+13.2f}$   {sum(3 * r[2] for r in real):>+15.2f}$              {sum(3 * r[3] for r in real):>+15.2f}$")

    # ---- 2. every POP the helper passed, from 12-02 on
    cands = []
    for e in decisions:
        sent = when(e['alert_at'])
        if sent.date() < datetime.date(2026, 12, 2):
            continue
        c = candidate(e['ticker'], sent, e.get('pop_high'))
        if c is None:
            continue
        f = pb.stop_buy(c, c['high'] * 1.01, 15)
        if f is not None:
            cands.append(dict(c, j=f[0], E=f[1]))
    cands.sort(key=lambda c: (c['one'][c['j']]['t'], c['sent']))
    days = sorted({c['day'] for c in cands})
    passed = collections.Counter(when(e['alert_at']).date() for e in decisions if when(e['alert_at']).date() >= datetime.date(2026, 12, 2))

    def chosen(per_day):
        taken, n, out = set(), collections.Counter(), []
        for c in cands:
            key = (c['tk'], c['day'])
            if key in taken or (per_day and n[c['day']] >= per_day):
                continue
            taken.add(key)
            n[c['day']] += 1
            out.append(c)
        return out
    print(f"\n2. EVERY POP THE HELPER PASSED, {days[0]:%m-%d} → {days[-1]:%m-%d} ({', '.join(f'{d:%m-%d} {passed[d]}' for d in days)}): the plan's buy from the real alert; "
          f"$300 a trade, net after commissions")
    for per_day, lab in ((5, 'the first five fills a day'), (None, 'every fill (one trade a stock a day)')):
        trs = chosen(per_day)
        print(f"\n  {lab}: {len(trs)} trades")
        print(f"  {'':<44}{'win':>5} {'avg':>7} {'net':>7} {'no best 2':>9} {'days +':>6}   {'target':>6} {'kept':>5} {'stop':>5} {'cut':>4}   " + ' / '.join(f'{d:%m-%d}' for d in days))
        for name, stop, cut in (('as set: stop -10%, kept over the band', 10.0, False), ('stop -15%, kept over the band', 15.0, False),
                                ('stop -10%, the cut, kept over the band', 10.0, True), ('THE NEW: stop -15%, the cut, kept over the band', 15.0, True)):
            got = [exit_of(c, stop, cut) for c in trs]
            net = [net_of(c, pct, how) for c, (pct, how) in zip(trs, got)]
            per = [sum(n for n, c in zip(net, trs) if c['day'] == d) for d in days]
            hows = collections.Counter('kept' if how in ('back to the floor', 'kept to the end') or how.startswith('closed under') else how for _, how in got)
            print(f"  {name:<44}{100 * sum(n > 0 for n in net) / len(net):>4.0f}% {statistics.fmean(p for p, _ in got):>+6.1f}% {sum(net):>+6.0f}$ {sum(sorted(net, reverse=True)[2:]):>+8.0f}$ "
                  f"{sum(x > 0 for x in per):>3}/{len(days)}   {hows['take-profit']:>6} {hows['kept']:>5} {hows['stop']:>5} {hows['cut']:>4}   " + ' / '.join(f'{x:+.0f}' for x in per))
        if args.list:
            print(f"\n    {'fill, Tashkent':<22}{'at':>8}   {'as set (-10%, band)':>30}   {'the new (-15%, cut, band)':>30}")
            for c in trs:
                a, b = exit_of(c, 10.0, False), exit_of(c, 15.0, True)
                t = c['one'][c['j']]['t'].astimezone(TASHKENT)
                print(f"    {t:%m-%d %H:%M} {c['tk']:<10}{c['E']:>8.4g}   {a[0]:>+6.1f}% {net_of(c, *a):>+7.2f}$ {a[1]:<14.14}   {b[0]:>+6.1f}% {net_of(c, *b):>+7.2f}$ {b[1]:<14.14}")


if __name__ == '__main__':
    main()
