"""The POP plan with a wider first stop, and with the stop of a kept trade nearer the target.

The operator, 2026-12-05, after pop_run_exit_study.py: "what if we move stp loss to 15%, not 10%?" Both readings:
the first stop at -12 / -15 / -20% of the buy instead of -10% (all sold at +20%), and, for a trade kept past +20% while
the price is over the upper band, its stop at +15% of the buy instead of +10%. pop_early_exit_study.py's trades, $300 a
trade, net after commissions; a stop sells 1% under its price; their own day's files only; --pess counts the low of
the buy's own minute.

Usage: python3 -I -B pop_stop_width_study.py . <the helper's candles folder> [--pess]"""
import sys, os, glob, datetime, collections, statistics
here = sys.argv[1]
sys.path.insert(0, here); sys.path.insert(0, os.path.join(here, '..', 'vwap-setup'))
import band_break_study as bb, pop_early_exit_study as ee, pop_break_study as pb, pop_tf_study as pt, live_start_study as ls
from bk_tf_study import load
bb.PESS = ee.PESS = '--pess' in sys.argv
data = load(sys.argv[2])
own = {(os.path.basename(f)[:-5], datetime.date.fromisoformat(os.path.basename(os.path.dirname(f)))) for f in glob.glob(os.path.join(sys.argv[2], '*', '*.json'))}
data = {k: v for k, v in data.items() if k in own}
pt.RANGES = ls.ONE
bands, filled = {}, []
for c in ee.pops(data):
    f = pb.stop_buy(c, c['high'] * 1.01, 15)
    if f is None:
        continue
    key = id(c['bars'])
    if key not in bands:
        bands[key] = bb.band(c['bars'])
    filled.append(dict(c, j=f[0], E=f[1], basis=bands[key][0], upper=bands[key][1]))
filled.sort(key=lambda c: (c['one'][c['j']]['t'], c['sent']))
days = sorted({c['day'] for c in filled})
def chosen(per_day):
    taken, n, out = set(), collections.Counter(), []
    for c in filled:
        key = (c['tk'], c['day'])
        if key in taken or (per_day and n[c['day']] >= per_day):
            continue
        taken.add(key); n[c['day']] += 1; out.append(c)
    return out
net_of = lambda c, pct, how: 3 * pct - ls.fees(dict(E=c['E'], pct=pct, how=how, quarter=False), 300, ls.fixed)
def plain(sl):
    def fn(c):
        ee.SL = sl
        r = ee.play(c, None)
        ee.SL = 10.0
        return r[:2]
    return fn
for per_day, lab in ((5, 'THE POP PLAN: 5 A DAY'), (None, 'EVERY POP FILL')):
    trs = chosen(per_day)
    print(f"\n{lab}: {len(trs)} trades{' (the buy minute\'s low counted)' if bb.PESS else ''}")
    print(f"  {'':<58}{'win':>5} {'net':>7} {'no best 2':>9} {'days +':>6} {'stopped':>8}   " + ' / '.join(f'{d:%m-%d}' for d in days))
    rows = []
    for sl in (10.0, 12.0, 15.0, 20.0):
        rows.append((f'stop -{sl:g}%, all sold at +20%', plain(sl)))
    for sl in (10.0, 15.0):
        for floor in (10, 15):
            rows.append((f'stop -{sl:g}%, kept over the band with the stop at +{floor}%', lambda c, sl=sl, floor=floor: bb.play_run(c['one'], c['j'], c['E'], c['bars'], c['basis'], c['upper'], 'band', floor, 20.0, sl)[:2]))
    for name, fn in rows:
        got = [fn(c) for c in trs]
        net = [net_of(c, pct, how) for c, (pct, how) in zip(trs, got)]
        per = [sum(n for n, c in zip(net, trs) if c['day'] == d) for d in days]
        print(f"  {name:<58}{100 * sum(n > 0 for n in net) / len(net):>4.0f}% {sum(net):>+6.0f}$ {sum(sorted(net, reverse=True)[2:]):>+8.0f}$ {sum(x > 0 for x in per):>3}/{len(days)} {sum(how == 'stop' for _, how in got):>8}   " + ' / '.join(f'{x:+.0f}' for x in per))
