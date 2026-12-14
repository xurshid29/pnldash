#!/usr/bin/env python3
"""The first pullback to the basis after the band starts to widen (2026-12-15).

The operator, with two 2-minute charts of CNEY (12-10, Bollinger band 15, 2, an EMA basis), arrows on two pullbacks:
"can we catch such pullbacks/bounces …? So, only when bb starts widening and price moves up by bb upper row, and
price pulls back to its basis". Our script's relatives both fired there and both gray: LINE (it fired on its 5% fall,
before the basis) and the BK (at the basis, but it knows nothing of the band).

The rule, on 2-minute candles built from the helper's saved 1-minute ones (the minutes nothing traded in dropped,
as a chart has none):

  the push    a candle closes over the band's upper line while the band has widened: its width (upper − lower over
              the basis) is at least --widen times what it was --back candles before. The push goes on while candles
              close over the basis; it must have --ride candles whose high reached the upper line.
  the pull    after the push's highest high, the first candle whose low comes within --tol % over the basis as the
              candle before left it. A close more than --fail % under the basis, or --wait candles, ends the setup.
              Only the first pullback of a push counts: a new one needs the band to start widening again.
  the buy     "touch": a waiting limit at that basis (filled at the open when the candle opens under it);
              "bounce": the open after the first green candle that closes over its basis, the touch candle or one of
              the --green candles after it.
  the exit    the operator's click: take-profit and stop from the buy, played on the 1-minute candles (a candle that
              reaches both counts as the stop); what is still held at the day's last candle is sold at its close.

Counted only from the stock's first POP alert of the day on (the helper's log): a stock's candles are saved because it
popped, so anything before that alert is a look ahead. Days before 12-02 are left out (only yellow POPs' stocks were
saved then).

  python3 band_walk_pullback_study.py <tools/tws-bridge/logs> [--widen 1.5 --back 5 --ride 2 --tol 1 --list]
"""
import argparse
import collections
import datetime
import glob
import json
import math
import os
import zoneinfo

ET = zoneinfo.ZoneInfo('America/New_York')
TASHKENT = zoneinfo.ZoneInfo('Asia/Tashkent')
FIRST_DAY = datetime.date(2026, 12, 2)


def load(logs):
    """(ticker, New York day) → the stock's traded 1-minute candles up to that day's end, from all its files."""
    by = collections.defaultdict(dict)
    own = set()
    for f in sorted(glob.glob(os.path.join(logs, 'candles', '*', '*.json'))):
        d = json.load(open(f))
        if not d.get('candles'):
            continue
        own.add((d['ticker'], datetime.date.fromisoformat(os.path.basename(os.path.dirname(f)))))
        for c in d['candles']:
            if c[5] > 0:
                by[d['ticker']][c[0]] = c
    out = {}
    for tk, cs in by.items():
        rows = [(c[0], c[1], c[2], c[3], c[4], float(c[5])) for c in (cs[k] for k in sorted(cs))]
        for (t2, day) in [k for k in own if k[0] == tk]:
            end = datetime.datetime.combine(day + datetime.timedelta(days=1), datetime.time(0), ET).timestamp()
            out[(tk, day)] = [r for r in rows if r[0] < end]
    return out


def first_alerts(logs):
    """(ticker, New York day) → the time of the stock's first POP alert the helper heard that day."""
    first = {}
    for f in sorted(glob.glob(os.path.join(logs, '2026-*.jsonl'))):
        for line in open(f):
            if '"auto_' not in line:
                continue
            r = json.loads(line)
            if r.get('type') not in ('auto_alert', 'auto_decision', 'auto_recorded') or not r.get('alert_at') or not r.get('ticker'):
                continue
            ts = datetime.datetime.fromisoformat(r['alert_at'].replace('Z', '+00:00')).timestamp()
            key = (r['ticker'].upper(), datetime.datetime.fromtimestamp(ts, ET).date())
            first[key] = min(ts, first.get(key, ts))
    return first


def two_minute(rows):
    out = []
    for t, o, h, l, c, v in rows:
        b = t // 120 * 120
        if out and out[-1][0] == b:
            x = out[-1]
            x[2], x[3], x[4], x[5] = max(x[2], h), min(x[3], l), c, x[5] + v
        else:
            out.append([b, o, h, l, c, v])
    return out


def band(cs, n=15, mult=2.0):
    """The chart's band: an EMA basis, the deviation of the last n closes (about their own mean, as Pine's ta.stdev)."""
    basis, up, lo = [], [], []
    k = 2.0 / (n + 1)
    e = None
    for i, c in enumerate(cs):
        e = c[4] if e is None else e + k * (c[4] - e)
        if i + 1 < n:
            basis.append(None), up.append(None), lo.append(None)
            continue
        w = [x[4] for x in cs[i + 1 - n:i + 1]]
        m = sum(w) / n
        sd = math.sqrt(sum((x - m) ** 2 for x in w) / n)
        basis.append(e), up.append(e + mult * sd), lo.append(e - mult * sd)
    return basis, up, lo


def find(cs, basis, up, lo, a):
    """The first pullbacks → (index of the touch candle, the level, the push's high, the push's first index)."""
    out = []
    width = [None if b is None or b <= 0 else (u - l) / b for b, u, l in zip(basis, up, lo)]
    state, start, top, top_i, rode = 'idle', None, None, None, 0
    for i in range(a.back + 15, len(cs)):
        t, o, h, l, c, v = cs[i]
        if basis[i] is None or basis[i - 1] is None:
            continue
        if state == 'idle':
            w0 = width[i - a.back]
            if c > up[i] and w0 and width[i] >= a.widen * w0:
                state, start, top, top_i, rode = 'push', i, h, i, 1
            continue
        level = basis[i - 1]
        if c < basis[i] * (1 - a.fail / 100) or i - top_i > a.wait:
            state = 'idle'
            continue
        if h > top:
            # a new high: the push goes on (a pullback is counted from the highest high)
            top, top_i = h, i
            if h >= up[i]:
                rode += 1
            continue
        # the ride is what was known before this candle: a waiting buy at the basis is placed ahead of the touch
        if i > top_i and l <= level * (1 + a.tol / 100):
            if rode >= a.ride:
                out.append((i, level, top, start))
            state = 'idle'
            continue
        if h >= up[i]:
            rode += 1
    return out


def play(one, start_ts, buy, tp, sl, limit=None):
    """From the first 1-minute candle at or after start_ts: (result %, how, minutes held). With `limit` (a waiting
    buy), from the first of them whose low reached it, and in that candle only the stop is looked at: its high may
    have come before the fill."""
    target, stop = buy * (1 + tp / 100), buy * (1 - sl / 100)
    last, filled = None, limit is None
    for t, o, h, l, c, v in one:
        if t < start_ts:
            continue
        fill_candle = False
        if not filled:
            if l > limit:
                continue
            filled, fill_candle, start_ts = True, True, t
        last = (t, c)
        if l <= stop:
            return ((min(o, stop) / buy - 1) * 100 if not fill_candle else -sl, 'stop', (t - start_ts) / 60)
        if h >= target and not fill_candle:
            return ((max(o, target) / buy - 1) * 100, 'target', (t - start_ts) / 60)
    if last is None:
        return None
    return ((last[1] / buy - 1) * 100, 'end', (last[0] - start_ts) / 60)


def trades(data, first, a, widen=None, ride=None):
    b = argparse.Namespace(**vars(a))
    if widen is not None:
        b.widen = widen
    if ride is not None:
        b.ride = ride
    out = []
    for (tk, day), rows in sorted(data.items()):
        if day < FIRST_DAY or (tk, day) not in first:
            continue
        cs = two_minute(rows)
        basis, up, lo = band(cs)
        lo_ts = datetime.datetime.combine(day, datetime.time(4, 0), ET).timestamp()
        hi_ts = datetime.datetime.combine(day, datetime.time(15, 30), ET).timestamp()
        one = [r for r in rows if r[0] >= lo_ts and r[0] < datetime.datetime.combine(day, datetime.time(20, 0), ET).timestamp()]
        for i, level, top, start in find(cs, basis, up, lo, b):
            t, o, h, l, c, v = cs[i]
            if t < max(lo_ts, first[(tk, day)]) or t >= hi_ts or level < a.min_price:
                continue
            row = dict(tk=tk, day=day, t=t, level=level, top=top, fall=(top / level - 1) * 100, push=(top / cs[start - 1][4] - 1) * 100)
            # the touch: a waiting limit at the level
            if l <= level:
                buy = min(o, level)
                # the candle is two minutes: the fill is put at its start, the 1-minute candles from there play it
                row['touch'] = (buy, play(one, t, buy, a.tp, a.sl, limit=level))
            # the bounce: the open after the first green close over its basis
            for j in range(i, min(i + 1 + a.green, len(cs) - 1)):
                if cs[j][4] > cs[j][1] and cs[j][4] > basis[j]:
                    buy = cs[j + 1][1]
                    row['bounce'] = (buy, play(one, cs[j + 1][0], buy, a.tp, a.sl))
                    break
                if cs[j][4] < basis[j] * (1 - a.fail / 100):
                    break
            out.append(row)
    return out


def line(name, rows, key, usd):
    got = [r[key][1] for r in rows if key in r and r[key][1] is not None]
    if not got:
        return f'  {name:44s} no trades'
    pct = [g[0] for g in got]
    wins = sum(1 for p in pct if p > 0)
    total = sum(p / 100 * usd for p in pct)
    best2 = sum(sorted(p / 100 * usd for p in pct)[-2:]) if len(pct) > 2 else 0
    how = collections.Counter(g[1] for g in got)
    return (f'  {name:44s} {len(pct):4d} trades  {wins / len(pct) * 100:3.0f}% in profit  avg {sum(pct) / len(pct):+5.1f}%  '
            f'sum {total:+7.0f}$  without the two best {total - best2:+7.0f}$   target {how["target"]} / stop {how["stop"]} / end {how["end"]}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs')
    ap.add_argument('--widen', type=float, default=1.5)
    ap.add_argument('--back', type=int, default=5)
    ap.add_argument('--ride', type=int, default=2)
    ap.add_argument('--tol', type=float, default=1.0)
    ap.add_argument('--fail', type=float, default=3.0)
    ap.add_argument('--wait', type=int, default=15)
    ap.add_argument('--green', type=int, default=3)
    ap.add_argument('--tp', type=float, default=20.0)
    ap.add_argument('--sl', type=float, default=10.0)
    ap.add_argument('--usd', type=float, default=300.0)
    ap.add_argument('--min-price', type=float, default=0.5)
    ap.add_argument('--list', action='store_true')
    a = ap.parse_args()
    data, first = load(a.logs), first_alerts(a.logs)
    days = sorted({d for (_, d) in data if d >= FIRST_DAY})
    print(f'{len(days)} days ({days[0]} → {days[-1]}), {sum(1 for k in data if k[1] >= FIRST_DAY and k in first)} stock-days with a POP alert; '
          f'2-minute candles, band 15 / 2 on an EMA; ${a.usd:.0f} a trade, +{a.tp:g}% / −{a.sl:g}%')
    rule = trades(data, first, a)
    print(f'\nThe rule as said (band at least {a.widen}× wider than {a.back} candles before, {a.ride}+ candles at the upper line, low within {a.tol}% of the basis):')
    print(f'  {len(rule)} pullbacks, {len(rule) / len(days):.1f} a day; the fall from the push\'s high to the basis: median {sorted(r["fall"] for r in rule)[len(rule) // 2]:.1f}%')
    print(line('bought at the basis (a waiting limit)', rule, 'touch', a.usd))
    print(line('bought after the first green close', rule, 'bounce', a.usd))
    for name, kw in (('…any band (no widening asked)', dict(widen=0.0)), ('…no ride asked (one close over the line)', dict(ride=1)), ('…neither', dict(widen=0.0, ride=1))):
        other = trades(data, first, a, **kw)
        print(f'\n{name}: {len(other)} pullbacks')
        print(line('bought at the basis', other, 'touch', a.usd))
        print(line('bought after the first green close', other, 'bounce', a.usd))
    print('\nBy day, the rule as said, bought at the basis / after the green close:')
    for d in days:
        rs = [r for r in rule if r['day'] == d]
        t = sum(r['touch'][1][0] / 100 * a.usd for r in rs if 'touch' in r and r['touch'][1])
        b = sum(r['bounce'][1][0] / 100 * a.usd for r in rs if 'bounce' in r and r['bounce'][1])
        print(f'  {d}  {len(rs):3d} pullbacks   {t:+6.0f}$ / {b:+6.0f}$')
    if a.list:
        print('\nEvery pullback of the rule (Tashkent time of the touch candle):')
        for r in rule:
            when = datetime.datetime.fromtimestamp(r['t'], TASHKENT).strftime('%m-%d %H:%M')
            tt = r.get('touch')
            bb = r.get('bounce')
            f = lambda x: 'none' if x is None or x[1] is None else f'{x[0]:.4g} → {x[1][0]:+.1f}% {x[1][1]} {x[1][2]:.0f}m'
            print(f'  {when} {r["tk"]:5s} basis {r["level"]:.4g}  push high {r["top"]:.4g} (−{r["fall"]:.0f}%)   touch {f(tt)}   bounce {f(bb)}')


if __name__ == '__main__':
    main()
