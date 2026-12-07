"""The POP plan's trades with the +20% target left open while the price is over the Bollinger upper band.

The operator, 2026-12-05: "what if we check before exitting at +20%, if it above the bb upper row keep running?"
pop_early_exit_study.py's trades (the plan as the helper runs it), each played as set (all sold at +20%, stop -10%) and
with band_break_study.play_run: when +20% trades, the level is held against the upper band (20, 2, an EMA basis, 3-minute
candles) as the last finished candle left it; over it the shares are kept, with a stop at +0 / +10 / +15% of the buy, until
a 3-minute candle closes under its upper band (or under its basis), then sold at the next one-minute open. $300 a trade,
net after commissions; their own day's files only; `--pess` counts the low of the buy's own minute; `--stop N` puts the
stop N% under the buy (10 as the plan has it; the operator, 2026-12-08: "if stop -15% ?").

Usage: python3 -I -B pop_run_exit_study.py . <the helper's candles folder> [--pess] [--stop 15]"""
import sys, os, glob, datetime, collections, statistics
here = sys.argv[1]
sys.path.insert(0, here)
sys.path.insert(0, os.path.join(here, '..', 'vwap-setup'))
import band_break_study as bb
import pop_early_exit_study as ee
import pop_break_study as pb
import pop_tf_study as pt
import live_start_study as ls
from bk_tf_study import load
bb.PESS = ee.PESS = '--pess' in sys.argv
STOP = float(sys.argv[sys.argv.index('--stop') + 1]) if '--stop' in sys.argv else 10.0
ee.SL = STOP
data = load(sys.argv[2])
own = {(os.path.basename(f)[:-5], datetime.date.fromisoformat(os.path.basename(os.path.dirname(f)))) for f in glob.glob(os.path.join(sys.argv[2], '*', '*.json'))}
data = {k: v for k, v in data.items() if k in own}
pt.RANGES = ls.ONE
cands = ee.pops(data)
days = sorted({c['day'] for c in cands})
bands = {}
filled = []
for c in cands:
    f = pb.stop_buy(c, c['high'] * 1.01, 15)
    if f is None:
        continue
    key = id(c['bars'])
    if key not in bands:
        bands[key] = bb.band(c['bars'])
    filled.append(dict(c, j=f[0], E=f[1], basis=bands[key][0], upper=bands[key][1]))
filled.sort(key=lambda c: (c['one'][c['j']]['t'], c['sent']))
def chosen(per_day):
    taken, n, out = set(), collections.Counter(), []
    for c in filled:
        key = (c['tk'], c['day'])
        if key in taken or (per_day and n[c['day']] >= per_day):
            continue
        taken.add(key); n[c['day']] += 1; out.append(c)
    return out
net_of = lambda c, pct, how: 3 * pct - ls.fees(dict(E=c['E'], pct=pct, how=how, quarter=False), 300, ls.fixed)
for per_day, lab in ((5, 'THE POP PLAN: 5 A DAY'), (None, 'EVERY POP FILL')):
    trs = chosen(per_day)
    print(f"\n{lab}: {len(trs)} trades{' (the buy minute\'s low counted)' if bb.PESS else ''}")
    print(f"  {'':<52}{'win':>5} {'net':>7} {'no best 2':>9} {'days +':>6}   " + ' / '.join(f'{d:%m-%d}' for d in days))
    rows = [(f'as set: all sold at +20%, stop -{STOP:g}%', lambda c: ee.play(c, None)[:2])]
    for mode, words in (('band', 'a 3m close under the upper band'), ('basis', 'a 3m close under the basis')):
        for floor in (0, 10, 15):
            rows.append((f'kept till {words}, stop at +{floor}%', lambda c, mode=mode, floor=floor: bb.play_run(c['one'], c['j'], c['E'], c['bars'], c['basis'], c['upper'], mode, floor, sl=STOP)[:2]))
    for name, fn in rows:
        got = [fn(c) for c in trs]
        net = [net_of(c, pct, how) for c, (pct, how) in zip(trs, got)]
        per = [sum(n for n, c in zip(net, trs) if c['day'] == d) for d in days]
        ran = [pct for pct, how in got if how in ('back to the floor', 'kept to the end') or how.startswith('closed under')]
        sold = sum(how == 'take-profit' for _, how in got)
        more = f"   [+20% traded on {len(ran) + sold}: {sold} sold there, {len(ran)} kept: {statistics.fmean(ran):+.1f}% a trade, best {max(ran):+.0f}%, {sum(x < 20 for x in ran)} ended under +20%]" if ran and not name.startswith('as set') else ''
        print(f"  {name:<52}{100 * sum(n > 0 for n in net) / len(net):>4.0f}% {sum(net):>+6.0f}$ {sum(sorted(net, reverse=True)[2:]):>+8.0f}$ {sum(x > 0 for x in per):>3}/{len(days)}   " + ' / '.join(f'{x:+.0f}' for x in per) + more)
