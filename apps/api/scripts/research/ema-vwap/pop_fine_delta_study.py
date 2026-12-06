"""The helper's 5-second candles on the POP's exits: the volume delta read from seconds, and the first stop's width.

The operator, 2026-12-06, after adding the companion indicator that reads a candle's volume delta from 5-second slices
(apps/web/src/tv/volume-delta-seconds.pine): "would those 5 sec data help with POP exits?" Since 12-03 the helper keeps
TWS's 5-second candles of the hour around every POP it buys or would buy (five minutes before the alert to 55 after).
This replays the plan on them, so what is measured is those 55 minutes: a trade that is still open at the hour's end is
counted at its last price.

  the buy     as the helper's: a buy stop 1% over the POP candle's high (the alert's `pop_high`, from the helper's log),
              limit 1% over that, 15 minutes; the exits from that trigger (+20% / -10%). Every such POP, not five a day.
  the delta   of each 3-minute candle, two ways: from the one-minute candles inside it (TradingView's own CVD on the
              operator's plan) and from the 5-second candles inside it (the companion indicator). A slice counts whole
              as bought when it closed over its open, as sold when under; a slice that closed where it opened goes by
              its close against the slice before, and failing that as the slice before went.
  the watch   a red delta candle arms its own low for the next two candles; the trade is sold when a 5-second candle
              trades under it (at the next 5-second candle's open, 1% slippage). "strong" = at least 30% of the candle's
              volume sold on balance; "big" = at least twice the average size of the deltas before it in the hour
              (three or more of them).

1. How the two readings of the delta differ.
2. The watch as an exit, each reading, the target standing and with no target (the sign asked in profit only).
3. The first stop's width at 5-second resolution (what the 5-second candles were saved for).

Reads decision lines and candle files only, prints no secret.
Usage: python3 -I -B pop_fine_delta_study.py <the helper's logs folder>
"""
import collections
import datetime
import glob
import json
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import live_start_study as ls  # noqa: E402

SLIP = 1.0
BAR = 180


def iso(s):
    return datetime.datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp()


def signs(slices):
    """+1 / -1 for each slice [o, c] in order, TradingView's way."""
    out, last, prev_c = [], 0, None
    for o, c in slices:
        s = 1 if c > o else -1 if c < o else 0
        if s == 0 and prev_c is not None:
            s = 1 if c > prev_c else -1 if c < prev_c else last
        last, prev_c = s, c
        out.append(s)
    return out


def three_minute(bars):
    """The hour's 5-second candles → its 3-minute candles, each with both deltas: [{t, o, h, l, c, v, d5, d1, end}]
    (`end` = the index of its last 5-second candle)."""
    s5 = signs([(b[1], b[4]) for b in bars])
    minutes = collections.OrderedDict()
    for i, b in enumerate(bars):
        minutes.setdefault(b[0] // 60, []).append(i)
    m_sign = dict(zip(minutes, signs([(bars[ix[0]][1], bars[ix[-1]][4]) for ix in minutes.values()])))
    out = collections.OrderedDict()
    for i, b in enumerate(bars):
        c = out.setdefault(b[0] // BAR, dict(t=b[0] // BAR * BAR, o=b[1], h=b[2], l=b[3], c=b[4], v=0.0, d5=0.0, d1=0.0, end=i))
        c['h'], c['l'], c['c'], c['v'], c['end'] = max(c['h'], b[2]), min(c['l'], b[3]), b[4], c['v'] + b[5], i
        c['d5'] += s5[i] * b[5]
        c['d1'] += m_sign[b[0] // 60] * b[5]
    return list(out.values())


def load(logs):
    highs = {}
    for f in sorted(glob.glob(os.path.join(logs, '*.jsonl'))):
        for line in open(f):
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if e.get('type') == 'auto_decision' and e.get('alert_at') and e.get('pop_high') is not None:
                highs.setdefault((e['ticker'], e['alert_at'][:19]), e['pop_high'])
    out = []
    for f in sorted(glob.glob(os.path.join(logs, 'candles-5s', '*', '*.json'))):
        d = json.load(open(f))
        high = highs.get((d['ticker'], d['alert_at'][:19]))
        if high is None or not d.get('candles'):
            continue
        out.append(dict(tk=d['ticker'], day=d['day'], at=iso(d['alert_at']), high=high, bars=d['candles']))
    return out


def buy(a):
    """→ (the index of the 5-second candle the buy fills in, the price, the trigger) or None."""
    trigger = a['high'] * 1.01
    for i, b in enumerate(a['bars']):
        if b[0] < a['at']:
            continue
        if b[0] >= a['at'] + 900:
            return None
        if b[2] >= trigger:
            E = max(trigger, b[1])
            return (i, E, trigger) if E <= trigger * 1.01 else None
    return None


def play(a, j, E, base, sign=None, tp=20.0, sl=10.0):
    """From the candle after the buy: the stop, the target, then `sign(i)` (asked after 5-second candle i; sold at the
    next one's open). → (pct, how)"""
    bars = a['bars']
    stop, target = base * (1 - sl / 100), base * (1 + tp / 100)
    for i in range(j + 1, len(bars)):
        _, o, h, l, c, _, _ = bars[i]
        if l <= stop:
            return (min(stop, o) * (1 - SLIP / 100) / E - 1) * 100, 'stop'
        if h >= target:
            return (max(target, o) / E - 1) * 100, 'take-profit'
        if sign and sign(i) and i + 1 < len(bars):
            return (bars[i + 1][1] * (1 - SLIP / 100) / E - 1) * 100, 'early'
    return (bars[-1][4] / E - 1) * 100, 'open at the end'


def watch(a, j, E, key, kind, in_profit, hold=2):
    """The sign of a watch on the 3-minute candles of `a` after the buy: `key` 'd5' | 'd1', `kind` 'red' | 'strong' | 'big'."""
    bars, tm = a['bars'], a['tm']
    closes = {c['end']: n for n, c in enumerate(tm)}
    state = {'level': None, 'until': -1}

    def armed(n):
        c, d = tm[n], tm[n][key]
        if d >= 0:
            return False
        if kind == 'strong':
            return c['v'] > 0 and d <= -0.3 * c['v']
        if kind == 'big':
            before = [abs(x[key]) for x in tm[:n]]
            return len(before) >= 3 and statistics.fmean(before) > 0 and abs(d) >= 2 * statistics.fmean(before)
        return True

    def sign(i):
        n = bars[i][0] // BAR - tm[0]['t'] // BAR
        hit = state['level'] is not None and n <= state['until'] and bars[i][3] < state['level'] and (not in_profit or bars[i][4] > E)
        if i in closes and tm[closes[i]]['end'] > j and armed(closes[i]):
            state['level'], state['until'] = tm[closes[i]]['l'], closes[i] + hold
        return hit
    return sign


def main():
    alerts = load(sys.argv[1])
    for a in alerts:
        a['tm'] = three_minute(a['bars'])
    days = sorted({a['day'] for a in alerts})
    trades = []
    for a in alerts:
        f = buy(a)
        if f is not None:
            trades.append(dict(a, j=f[0], E=f[1], base=f[2]))
    net_of = lambda t, pct, how: 3 * pct - ls.fees(dict(E=t['E'], pct=pct, how=how, quarter=False), 300, ls.fixed)
    print(f"{len(alerts)} POP hours of 5-second candles ({', '.join(f'{d} {sum(a['day'] == d for a in alerts)}' for d in days)}); "
          f"{len(trades)} of them fill the plan's buy; $300 a trade, net after commissions; each trade is followed to the end of its hour")

    # ---- 1. the two readings
    cs = [c for a in alerts for c in a['tm'] if c['v'] > 0]
    same = sum((c['d5'] > 0) == (c['d1'] > 0) for c in cs if c['d5'] != 0 and c['d1'] != 0)
    both = sum(c['d5'] != 0 and c['d1'] != 0 for c in cs)
    col = sum(((c['c'] > c['o']) == (c['d5'] > 0)) for c in cs if c['c'] != c['o'] and c['d5'] != 0)
    col1 = sum(((c['c'] > c['o']) == (c['d1'] > 0)) for c in cs if c['c'] != c['o'] and c['d1'] != 0)
    coloured = sum(c['c'] != c['o'] and c['d5'] != 0 for c in cs)
    coloured1 = sum(c['c'] != c['o'] and c['d1'] != 0 for c in cs)
    print(f"\n1. THE TWO READINGS ({len(cs)} three-minute candles with trades)")
    print(f"  the delta from 5-second slices and the one from one-minute slices have the same sign on {100 * same / both:.0f}% of them")
    print(f"  the candle's own colour: the one-minute delta has it on {100 * col1 / coloured1:.0f}%, the 5-second delta on {100 * col / coloured:.0f}%")
    size = [abs(c['d5']) / c['v'] for c in cs]
    size1 = [abs(c['d1']) / c['v'] for c in cs]
    print(f"  how one-sided a candle reads (|delta| / volume, median): one-minute {statistics.median(size1):.2f}, 5-second {statistics.median(size):.2f}")
    for key, name in (('d1', 'one-minute'), ('d5', '5-second')):
        red = [(a, n) for a in alerts for n, c in enumerate(a['tm'][:-3]) if c['v'] > 0 and c[key] < 0]
        broke = [(a, n) for a, n in red if min(a['tm'][n + 1]['l'], a['tm'][n + 2]['l']) < a['tm'][n]['l']]
        print(f"  a red {name} delta: its low breaks within 2 candles after {100 * len(broke) / len(red):.0f}% of {len(red)}")

    # ---- 2. the watch
    def table(title, rows):
        print(f"\n{title}")
        print(f"  {'':<58}{'trades':>6} {'win':>5} {'avg':>7} {'net':>7} {'no best 2':>9}   {'+20%':>5} {'stop':>5} {'sign':>5} {'open':>5}   " + ' / '.join(days))
        for name, fn in rows:
            got = [fn(t) for t in trades]
            net = [net_of(t, pct, how) for t, (pct, how) in zip(trades, got)]
            per = [sum(n for n, t in zip(net, trades) if t['day'] == d) for d in days]
            cnt = collections.Counter(how for _, how in got)
            print(f"  {name:<58}{len(got):>6} {100 * sum(n > 0 for n in net) / len(net):>4.0f}% {statistics.fmean(p for p, _ in got):>+6.1f}% {sum(net):>+6.0f}$ "
                  f"{sum(sorted(net, reverse=True)[2:]):>+8.0f}$   {cnt['take-profit']:>5} {cnt['stop']:>5} {cnt['early']:>5} {cnt['open at the end']:>5}   " + ' / '.join(f'{x:+.0f}' for x in per))

    as_set = ('as set: all at +20%, stop -10%', lambda t: play(t, t['j'], t['E'], t['base']))
    rows = [as_set]
    for key, name in (('d1', 'one-minute slices (the built-in CVD)'), ('d5', '5-second slices (the companion)')):
        for kind, words in (('red', 'a red delta'), ('strong', 'a strong red delta'), ('big', 'a big red delta')):
            rows.append((f'watch: {words}, {name}', lambda t, key=key, kind=kind: play(t, t['j'], t['E'], t['base'], watch(t, t['j'], t['E'], key, kind, False))))
    table('2. THE WATCH AS AN EXIT, the stop -10% and the target +20% standing', rows)
    rows = [as_set]
    for key, name in (('d1', 'one-minute slices (the built-in CVD)'), ('d5', '5-second slices (the companion)')):
        for kind, words in (('red', 'a red delta'), ('strong', 'a strong red delta'), ('big', 'a big red delta')):
            rows.append((f'watch: {words}, in profit, {name}', lambda t, key=key, kind=kind: play(t, t['j'], t['E'], t['base'], watch(t, t['j'], t['E'], key, kind, True), tp=100000.0)))
    table('2b. THE SAME WATCH WITH NO TARGET (the stop -10%; out only when a watch candle\'s low breaks, in profit)', rows)

    # ---- 3. the first stop
    rows = [(f'the first stop at -{sl:g}%{" (as set)" if sl == 10 else ""}', lambda t, sl=sl: play(t, t['j'], t['E'], t['base'], sl=sl)) for sl in (3, 5, 7, 10, 12, 15)]
    table('3. THE FIRST STOP\'S WIDTH, at 5-second resolution (all at +20%)', rows)
    lows = []
    for t in trades:
        seen = [b[3] for b in t['bars'][t['j'] + 1:t['j'] + 1 + 36]]        # the three minutes after the buy
        if seen:
            lows.append((min(seen) / t['base'] - 1) * 100)
    print(f"\n  the lowest price in the 3 minutes after the buy, against the trigger: median {statistics.median(lows):+.1f}%, "
          f"under -5% on {sum(x <= -5 for x in lows)} of {len(lows)}, under -10% on {sum(x <= -10 for x in lows)}")


if __name__ == '__main__':
    main()
