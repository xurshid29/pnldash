"""The breaks of the white lines on 10-minute candles: do the volume, the band's width or the wick tell the good from the bad?

The operator, 2026-12-08, with OXBR 12-07 (hardly any volume under its lines) and BYAH 12-02 (a line at the tip of a
long wick, the band wide open) on the 10-minute chart, after line10_study.py found the lines' breaks in profit 33 to
40% of the time: "maybe we should add some conditions by volume data", and "maybe we should not enter if bb too
extended, or price is breaking out huge wick, etc..".

line10_study.py's own lines and buys (its functions; the operator's settings: 10-minute candles, band 10 / 2 with the
script's EMA basis, the pullback within 1% of the basis or a fall of 5%, off at a close 3% under the basis or after 60
candles; a buy stop at the line while it stands; after the stock's first real POP alert of the day; one trade a stock
at a time; $300, net). Each buy is given readings that are known BEFORE it fills (the last finished 10-minute candle
before the breaking one, the push, the pullback), and the buys are split by each:

  volume    $ a minute over the ten candles before the break; the push's biggest candle against the 20 before it; the
            pullback's volume against the push's; the last candle's against the pullback's
  the band  its half width (upper over basis) in %; the level over the upper band; the level over the basis
  the wick  the line's own candle: its upper wick in % of the price, and as a part of the candle's range; red or green
  the rest  the pullback's depth and length; the stock's gain at the level; the hour

For each part: every fill under the exit as set (+20% / -10%, kept over the 2-minute band), the same in profit under
+10% / -10% (the win rate the operator is after), and how many of the six days the part is in profit. Then the parts
that stood out, alone and together, at five a day and on every fill; and the same on the indicator's band (SMA), as a
second look at whether a split is the lines' or this band's luck.

Usage: python3 -I -B line10_filter_study.py <the helper's logs folder> [--basis ema|sma] [--over 0]
"""
import argparse
import datetime
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import line10_study as L  # noqa: E402
import pop_real_scan as prs  # noqa: E402

TEN = ('plan', 10.0, 10.0, False)


def readings(f, cfg):
    """What is known of the line before its break → dict, None where a reading cannot be had."""
    c, ln = f['c'], f['ln']
    bars, basis, upper, index = L.signal(c, cfg['tf'], cfg['n'], cfg['kind'])
    ib = index.get(prs.start_of(c['times'][f['j']], cfg['tf']))
    if ib is None or ib < 1:
        return None
    p = ib - 1                                                       # the last finished candle before the breaking one
    if basis[p] is None or upper[p] is None:
        return None
    top, level = bars[ln['top']], ln['level']
    last10 = bars[max(0, p - 9):p + 1]
    minutes = len(last10) * cfg['tf']
    pull = bars[ln['touch']:p + 1]
    pull_v = statistics.fmean(b['v'] for b in pull) if pull else None
    rng = top['h'] - top['l']
    return dict(
        usd=sum(b['v'] * b['c'] for b in last10) / minutes if minutes else None,
        pvol=ln['pvol'],
        dry=(pull_v / ln['vmax']) if pull_v is not None and ln['vmax'] else None,
        back=(bars[p]['v'] / pull_v) if pull_v else None,
        bw=(upper[p] / basis[p] - 1) * 100,
        over_up=(level / upper[p] - 1) * 100,
        over_mid=(level / basis[p] - 1) * 100,
        wick=(top['h'] - max(top['o'], top['c'])) / top['h'] * 100,
        wick_part=(top['h'] - max(top['o'], top['c'])) / rng if rng > 0 else 0.0,
        red=top['c'] < top['o'],
        depth=(1 - ln['low'] / level) * 100,
        age=p - ln['touch'] + 1,
        gain=ln['gain'],
        hour=L.minute_of(f['trig']),
        strong=ln['strong'],
    )


def band_of(v, cuts):
    for name, lo, hi in cuts:
        if (lo is None or v >= lo) and (hi is None or v < hi):
            return name
    return None


SPLITS = [
    ('VOLUME: $ a minute over the ten candles before the break', 'usd', [('under $2K', None, 2e3), ('$2K-10K', 2e3, 1e4), ('$10K-50K', 1e4, 5e4), ('$50K and more', 5e4, None)]),
    ("VOLUME: the push's biggest candle against the 20 before it", 'pvol', [('under 5x', None, 5), ('5-20x', 5, 20), ('20x and more', 20, None)]),
    ("VOLUME: the pullback's candles against the push's biggest", 'dry', [('under a tenth (dried up)', None, 0.1), ('a tenth to a third', 0.1, 1 / 3), ('a third and more', 1 / 3, None)]),
    ("VOLUME: the last candle against the pullback's average", 'back', [('under half', None, 0.5), ('half to 1.5x', 0.5, 1.5), ('1.5x and more (coming back)', 1.5, None)]),
    ("THE BAND: upper line over the basis", 'bw', [('under 4%', None, 4), ('4-8%', 4, 8), ('8-15%', 8, 15), ('15% and more (wide open)', 15, None)]),
    ('THE BAND: the level over the upper line', 'over_up', [('under it', None, 0), ('0-5% over', 0, 5), ('5-15% over', 5, 15), ('15% and more over', 15, None)]),
    ('THE BAND: the level over the basis', 'over_mid', [('under 5%', None, 5), ('5-10%', 5, 10), ('10-20%', 10, 20), ('20% and more', 20, None)]),
    ("THE WICK: the line's candle, its upper wick in % of the price", 'wick', [('under 1%', None, 1), ('1-3%', 1, 3), ('3-6%', 3, 6), ('6% and more (a long wick)', 6, None)]),
    ("THE WICK: ...as a part of that candle's range", 'wick_part', [('under a fifth', None, 0.2), ('a fifth to a half', 0.2, 0.5), ('half and more', 0.5, None)]),
    ("THE WICK: the line's candle closed", 'red', [('green', False, True), ('red', True, None)]),
    ("THE PULLBACK: its depth under the level", 'depth', [('under 5%', None, 5), ('5-10%', 5, 10), ('10-20%', 10, 20), ('20% and more', 20, None)]),
    ('THE PULLBACK: candles from its start to the break', 'age', [('1', None, 2), ('2-3', 2, 4), ('4-9', 4, 10), ('10 and more', 10, None)]),
    ("THE STOCK: its gain on the day at the level", 'gain', [('under +20%', None, 20), ('+20% to +50%', 20, 50), ('+50% to +100%', 50, 100), ('+100% and more', 100, None)]),
    ('THE HOUR of the break (New York)', 'hour', [('04:00-07:00', 240, 420), ('07:00-09:30', 420, 570), ('09:30-12:00', 570, 720), ('12:00-16:00', 720, 960), ('16:00-20:00', 960, 1200)]),
]


def line(label, trs, days, width=34):
    if not trs:
        return f"    {label:<{width}}{0:>4}"
    s = L.summary(trs, days)
    ten = L.take([t['f'] for t in trs], TEN)
    win10 = 100 * sum(t['net'] > 0 for t in ten) / len(ten) if ten else 0
    stops = sum(t['how'] == 'stop' for t in trs)
    return (f"    {label:<{width}}{s['n']:>4} {s['win']:>4.0f}% {s['avg']:>+6.1f}% {s['net']:>+7.0f}$ {s['rest']:>+7.0f}$  {100 * stops / s['n']:>3.0f}% stopped"
            f"   {win10:>3.0f}% at +10/-10   {s['up']}/{len(days)}   " + ' '.join(f'{x:>+5.0f}' for x in s['per']))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs')
    ap.add_argument('--alerts', default=os.path.join(L.HERE, 'data', 'pop_brk_live_1208.csv'))
    ap.add_argument('--to', default='2026-12-07')
    ap.add_argument('--basis', default='ema', choices=('ema', 'sma'))
    ap.add_argument('--over', type=float, default=0.0)
    args = ap.parse_args()
    L.OVER = args.over
    cfg = dict(L.BASE, kind=args.basis)
    last_day = datetime.date.fromisoformat(args.to)
    first, _, popped = L.first_pops(args.alerts, args.logs)
    _, _, ctxs, _ = L.contexts(args.logs, first, popped)
    days = sorted({c['day'] for c in ctxs if c['day'] <= last_day})
    ctxs = [c for c in ctxs if c['day'] in days]
    cands = L.keep(L.candidates(ctxs, cfg, 'W')[0], days)
    for f in cands:
        f['r'] = readings(f, cfg)
    cands = [f for f in cands if f['r'] is not None]
    print(f"{len(ctxs)} stock-days on {len(days)} days ({', '.join(f'{d:%m-%d}' for d in days)}); every white line of the script on 10-minute candles, band 10 / 2 {args.basis.upper()}; "
          f"a buy stop {'at' if not args.over else f'{args.over:g}% over'} the line; after the stock's first POP alert; {len(cands)} buys with readings")
    hdr = f"    {'':<34}{'n':>4} {'win':>5} {'avg':>7} {'net':>8} {'-best2':>8}  {'':>11}   {'':>16}   {'d+':>3}   " + ' '.join(f'{d:%m-%d}' for d in days)
    every = L.take(cands, L.AS_SET)
    print("\nEVERY FILL (one trade a stock at a time), the exit as set; 'win' = in profit after commissions; d+ = days in profit")
    print(hdr)
    print(line('all of them', every, days))

    print("\n1. BY EACH READING (known before the buy fills)")
    for title, key, cuts in SPLITS:
        print(f"  {title}")
        print(hdr)
        for name, lo, hi in cuts:
            if key == 'red':
                part = [f for f in cands if f['r']['red'] == lo]
            else:
                part = [f for f in cands if f['r'][key] is not None and band_of(f['r'][key], [(name, lo, hi)])]
            print(line(name, L.take(part, L.AS_SET), days))

    print("\n2. TOGETHER: conditions on the buy, five a day and every fill (the exit as set | all at +20% | +10% / -10%)")
    R = lambda f: f['r']
    conds = [
        ('all of them', lambda f: True),
        ('$10K a minute and more', lambda f: R(f)['usd'] >= 1e4),
        ('$50K a minute and more', lambda f: R(f)['usd'] >= 5e4),
        ('the band under 8% wide', lambda f: R(f)['bw'] < 8),
        ('the band under 15% wide', lambda f: R(f)['bw'] < 15),
        ('the wick under 3% of the price', lambda f: R(f)['wick'] < 3),
        ('the wick under a half of its candle', lambda f: R(f)['wick_part'] < 0.5),
        ('the level no more than 10% over the basis', lambda f: R(f)['over_mid'] < 10),
        ('the pullback 4 candles and more', lambda f: R(f)['age'] >= 4),
        ('a strong push (the script\'s purple tests)', lambda f: R(f)['strong']),
        ('$10K, band < 15%, wick < 3%', lambda f: R(f)['usd'] >= 1e4 and R(f)['bw'] < 15 and R(f)['wick'] < 3),
        ('$10K, band < 8%, wick < 3%', lambda f: R(f)['usd'] >= 1e4 and R(f)['bw'] < 8 and R(f)['wick'] < 3),
        ('$50K, band < 15%, wick < 3%', lambda f: R(f)['usd'] >= 5e4 and R(f)['bw'] < 15 and R(f)['wick'] < 3),
        ('$10K, wick < 3%, the level < 10% over the basis', lambda f: R(f)['usd'] >= 1e4 and R(f)['wick'] < 3 and R(f)['over_mid'] < 10),
        ('strong, $10K, wick < 3%', lambda f: R(f)['strong'] and R(f)['usd'] >= 1e4 and R(f)['wick'] < 3),
        ('the pullback under 5% deep', lambda f: R(f)['depth'] < 5),
        ('the level under 5% over the basis', lambda f: R(f)['over_mid'] < 5),
        ('the last candle under half the pullback\'s volume', lambda f: R(f)['back'] is not None and R(f)['back'] < 0.5),
        ('pullback 4+, the level < 10% over the basis', lambda f: R(f)['age'] >= 4 and R(f)['over_mid'] < 10),
        ('pullback 4+, under 10% deep', lambda f: R(f)['age'] >= 4 and R(f)['depth'] < 10),
        ('pullback 4+, the level < 10%, wick < 3%', lambda f: R(f)['age'] >= 4 and R(f)['over_mid'] < 10 and R(f)['wick'] < 3),
        ('pullback 4+, the level < 10%, strong', lambda f: R(f)['age'] >= 4 and R(f)['over_mid'] < 10 and R(f)['strong']),
    ]
    print(f"    {'':<46}{'FIVE A DAY: n':>14} {'win':>4} {'net':>7} {'-best2':>7} {'d+':>4} | {'plain':>6} | {'+10/-10':>12}    {'EVERY FILL: n':>14} {'win':>4} {'net':>7} {'d+':>4} | {'plain':>6} | {'+10/-10':>12}")
    for name, test in conds:
        part = [f for f in cands if test(f)]
        cells = []
        for per in (5, None):
            a = L.summary(L.take(part, L.AS_SET, per), days)
            pl = L.summary(L.take(part, L.PLAIN, per), days)
            t10 = L.summary(L.take(part, TEN, per), days)
            if per:
                cells.append(f"{a['n']:>14} {a['win']:>3.0f}% {a['net']:>+6.0f}$ {a['rest']:>+6.0f}$ {a['up']:>2}/{len(days)} | {pl['net']:>+5.0f}$ | {t10['win']:>3.0f}% {t10['net']:>+6.0f}$")
            else:
                cells.append(f"{a['n']:>14} {a['win']:>3.0f}% {a['net']:>+6.0f}$ {a['up']:>2}/{len(days)} | {pl['net']:>+5.0f}$ | {t10['win']:>3.0f}% {t10['net']:>+6.0f}$")
        print(f"    {name:<46}{cells[0]}    {cells[1]}")

    print("\n3. DO THE BEST ONES HOLD ELSEWHERE? every fill, the exit as set (n, in profit, net | in profit at +10/-10): on other candles and bands, and on each half of the days")
    best = [conds[0]] + [c for c in conds if c[0] in ('the pullback 4 candles and more', 'the level no more than 10% over the basis', 'pullback 4+, the level < 10% over the basis',
                                                      'pullback 4+, under 10% deep', 'the pullback under 5% deep', "the last candle under half the pullback's volume")]
    grids = [('10m / 10 EMA', dict(cfg, tf=10, n=10, kind='ema')), ('10m / 10 SMA', dict(cfg, tf=10, n=10, kind='sma')), ('5m / 10 EMA', dict(cfg, tf=5, n=10, kind='ema')),
             ('15m / 10 EMA', dict(cfg, tf=15, n=10, kind='ema')), ('3m / 20 EMA', dict(cfg, tf=3, n=20, kind='ema'))]
    sets = {}
    for gname, g in grids:
        got = L.keep(L.candidates(ctxs, g, 'W')[0], days)
        for f in got:
            f['r'] = readings(f, g)
        sets[gname] = [f for f in got if f['r'] is not None]
    half = len(days) // 2
    print(f"    {'':<46}" + ''.join(f"{g:>30}" for g, _ in grids) + f"{'first ' + str(half) + ' days':>26}{'last ' + str(len(days) - half) + ' days':>26}")
    for name, test in best:
        out = ''
        for gname, _ in grids:
            part = [f for f in sets[gname] if test(f)]
            a = L.summary(L.take(part, L.AS_SET), days)
            t10 = L.summary(L.take(part, TEN), days)
            out += f"{a['n']:>6} {a['win']:>3.0f}% {a['net']:>+6.0f}$ | {t10['win']:>3.0f}%  ".rjust(30)
        part = [f for f in cands if test(f)]
        for ds in (days[:half], days[half:]):
            sub = [f for f in part if f['c']['day'] in ds]
            a = L.summary(L.take(sub, L.AS_SET), ds)
            t10 = L.summary(L.take(sub, TEN), ds)
            out += f"{a['n']:>5} {a['win']:>3.0f}% {a['net']:>+6.0f}$ | {t10['win']:>3.0f}%".rjust(26)
        print(f"    {name:<46}{out}")


if __name__ == '__main__':
    main()
