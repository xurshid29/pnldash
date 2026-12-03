"""The POP's trades by the stock's day at the alert: its change since yesterday's close and the dollars traded so far.

The operator, 2026-12-03, after the first paper day of the live plan (five trades, −$119), with the charts and Finviz
pages of the losers (PAVS 0% on the day, 170K shares; EHGO +1%, 105K; PARA −2%; GP and BKYI +33%, about 1M shares) and
of two gainers the helper did not trade (LICN +71%, 21.6M shares; QXL +117%, 117M shares): the losers were spikes in
stocks that were not moving that day.

The POPs and the buy as the helper runs them (pop_break_exit_study.py: 3-minute candles, pop 10%, the 12% rule, yellow,
$0.50 and over, one range 04:00-16:00 New York, a buy stop 1% over the POP candle's high for 15 minutes, one trade a stock a
day) and the exit as set (a quarter at +10%, the stop −10% to the entry at +10%, then 15% / 10% from +40%; 1% slippage).
At the POP's alert, from the helper's TWS one-minute candles: the day's change (the last close against the day before's
regular close, TWS's or Yahoo's daily, as session_high_study.py takes it) and the dollars traded since 04:00 (each
candle's volume x its hlc3). And two RVols at the alert (the operator: "also, their rvols are too different"): the shares
traded since 04:00 against the stock's average day of the 20 sessions before (Yahoo's daily volume, split-adjusted like
the prices), and against the shares it traded the day before by the same clock time (TWS's candles of that day). $300 a trade, net after the commission estimate. A rule is asked before the counts.

Usage: python3 -I -B pop_day_study.py <the helper's candles folder>
"""
import collections
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import bk_close_study as bk  # noqa: E402
import bk_vwap_study as bv  # noqa: E402
import live_start_study as ls  # noqa: E402
import pop_break_exit_study as px  # noqa: E402
import pop_break_study as pb  # noqa: E402
import pop_tf_study as pt  # noqa: E402
import pop_vwap_stop_study as v  # noqa: E402
import session_high_study as sh  # noqa: E402
from bk_tf_study import load, TZ  # noqa: E402


def main():
    folder = sys.argv[1]
    data, closes = load(folder), bk.regular_closes(folder)
    pt.RANGES = ls.ONE
    cands = px.pops(data)
    days = sorted({c['day'] for c in cands})
    for c in cands:
        one = c['one']
        before = [r for r in one if r['t'] < c['sent']]
        pc = sh.prev_close(closes, c['tk'], c['day'], one)
        c['chg'] = None if pc is None or not before else (before[-1]['c'] / pc - 1) * 100
        c['usd'] = sum(r['v'] * (r['h'] + r['l'] + r['c']) / 3 for r in before)
        shares = sum(r['v'] for r in before)
        daily = bv.daily(c['tk'])
        past = [daily[d][3] for d in sorted(daily) if d < c['day']][-20:]
        avg = statistics.fmean(past) if len(past) >= 5 else None
        c['rv_avg'] = shares / avg if avg else None
        rows = data[(c['tk'], c['day'])]
        prev_days = sorted({r['t'].date() for r in rows if r['t'].date() < c['day']})
        if prev_days:
            pd = prev_days[-1]
            clock = c['sent'].hour * 60 + c['sent'].minute
            y = sum(r['v'] for r in rows if r['t'].date() == pd and r['t'].hour * 60 + r['t'].minute < clock)
            c['rv_prev'] = shares / y if y > 0 else None
        else:
            c['rv_prev'] = None
    filled = []
    for c in cands:
        f = pb.stop_buy(c, c['high'] * 1.01, 15)
        if f is not None:
            filled.append(dict(c, j=f[0], E=f[1]))
    filled.sort(key=lambda c: (c['one'][c['j']]['t'], c['sent']))

    def trades(want, per_day=None):
        taken, n, out = set(), collections.Counter(), []
        for c in filled:
            key = (c['tk'], c['day'])
            if not want(c) or key in taken or (per_day and n[c['day']] >= per_day):
                continue
            taken.add(key)
            n[c['day']] += 1
            pct, how, q = v.play(c['one'], c['j'], c['E'], c['E'] * 0.9)
            out.append(dict(c, pct=pct, how=how, quarter=q))
        return out

    head = (f"  {'':<44}{'trades':>6} {'win':>5} {'avg':>7} {'net':>7} {'no best 2':>9} {'days +':>6}   " + ' / '.join(f'{d:%m-%d}' for d in days))

    def row(label, trs):
        if not trs:
            return f'  {label:<44}{0:>6}'
        net = [3 * t['pct'] - ls.fees(t, 300, ls.fixed) for t in trs]
        per = [sum(n for n, t in zip(net, trs) if t['day'] == d) for d in days]
        return (f"  {label:<44}{len(trs):>6} {100 * sum(n > 0 for n in net) / len(net):>4.0f}% {statistics.fmean(t['pct'] for t in trs):>+6.1f}% "
                f"{sum(net):>+6.0f}$ {sum(sorted(net, reverse=True)[2:]):>+8.0f}$ {sum(x > 0 for x in per):>3}/{len(days)}   "
                + ' / '.join(f'{x:+.0f}' for x in per))

    print(f"{len(data)} stock-days, {days[0]} → {days[-1]}; {len(cands)} POPs the rule takes, {len(filled)} buys that would fill; "
          f"$300 a trade, net after commissions; the day's change known for {sum(c['chg'] is not None for c in filled)} of them")
    every = trades(lambda c: True)
    print('\nevery fill (one trade a stock a day), by the day\'s change at the alert')
    print(head)
    print(row('all', every))
    for lo, hi in ((-1e9, 10), (10, 20), (20, 50), (50, 100), (100, 1e9)):
        print(row(f'day change {lo if lo > -1e9 else "under"}{"" if lo <= -1e9 else "–"}{hi if hi < 1e9 else "…"}%', [t for t in every if t['chg'] is not None and lo <= t['chg'] < hi]))
    print(row('day change unknown', [t for t in every if t['chg'] is None]))
    print('\nby the dollars traded today by the alert')
    print(head)
    for lo, hi in ((0, 0.5e6), (0.5e6, 2e6), (2e6, 10e6), (10e6, 1e18)):
        print(row(f'${lo / 1e6:g}M–{"…" if hi > 1e17 else f"{hi / 1e6:g}M"}', [t for t in every if lo <= t['usd'] < hi]))

    for key, lab in (('rv_avg', "the shares so far against an average day (20 sessions)"), ('rv_prev', "the shares so far against the day before's by the same time")):
        print(f'\nby {lab}')
        print(head)
        for lo, hi in ((0, 0.25), (0.25, 1), (1, 3), (3, 10), (10, 1e18)):
            print(row(f'{lo:g}x–{"…" if hi > 1e17 else f"{hi:g}x"}', [t for t in every if t[key] is not None and lo <= t[key] < hi]))
        print(row('unknown', [t for t in every if t[key] is None]))

    print('\nas a rule, asked before the counts (a POP with no day change known is skipped by a change rule)')
    for per_day, lab in ((None, 'every fill'), (5, 'the live plan: 5 a day')):
        print(f'{lab}')
        print(head)
        print(row('no rule (as now)', trades(lambda c: True, per_day)))
        for g in (10, 20, 30, 50):
            print(row(f'day change at least {g}%', trades(lambda c, g=g: c['chg'] is not None and c['chg'] >= g, per_day)))
        for u in (1, 2, 5):
            print(row(f'${u}M traded today at least', trades(lambda c, u=u: c['usd'] >= u * 1e6, per_day)))
        for x in (0.5, 1, 3):
            print(row(f'shares so far >= {x:g}x an average day', trades(lambda c, x=x: c['rv_avg'] is not None and c['rv_avg'] >= x, per_day)))
        for x in (3, 10, 30):
            print(row(f"shares so far >= {x:g}x the day before's", trades(lambda c, x=x: c['rv_prev'] is not None and c['rv_prev'] >= x, per_day)))
        for g, u in ((20, 1), (20, 2), (30, 2)):
            print(row(f'day change >= {g}% and ${u}M traded', trades(lambda c, g=g, u=u: c['chg'] is not None and c['chg'] >= g and c['usd'] >= u * 1e6, per_day)))

    clk = lambda x: x.astimezone(TZ).strftime('%H:%M')
    print('\n  the live plan as now, one by one (times Asia/Tashkent): the day\'s change and the dollars traded at the alert')
    for t in trades(lambda c: True, 5):
        chg = '   —  ' if t['chg'] is None else f"{t['chg']:+5.0f}%"
        ra = '   —  ' if t['rv_avg'] is None else f"{t['rv_avg']:6.2f}x"
        rp = '    —  ' if t['rv_prev'] is None else f"{t['rv_prev']:7.1f}x"
        print(f"    {t['day']:%m-%d} {t['tk']:<5} POP {clk(t['sent'])} day {chg}  ${t['usd'] / 1e6:6.2f}M  rvol {ra} / {rp}  bought {t['E']:.4g}  {t['how']:<16} {t['pct']:+6.1f}%")


if __name__ == '__main__':
    main()
