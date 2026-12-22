#!/usr/bin/env python3
"""The 15m 2T on the WHOLE Momentum list, with the automation's own account rules (2026-12-22).

The operator: "Check how 2T setup implemented, and check if we can improve its profitability (with our current
automation settings) or not?"

docs/vwap-setup.md §27 measured the 2T (57% win, PF 3.07) on the helper's saved candle files. Three things made that
number too high, and this study does each of them the other way:

  the rule was tuned and scored on the same 16 days     here also on the 26 trading days before them
  a file exists only for a stock that had an alert      here every stock on the Momentum list (screener_results)
  a trade still open when its file ended was closed     here it is held to +25% / -8%, as the automation holds it
  at that price                                         (its exits are GTC and nothing sells at the day's end)

The signal is script v71 with the operator's settings, judged at candle #2's close as the helper judges it
(tools/tws-bridge computeT2Reading): two 15m candles that touch and hold a rising EMA 7, EMA 7 over EMA 20, a clean
candle #1, slope 2-5%, candle #1 slope from 1%, up 15% on the day, $150K in the two candles, EMA 7 within 18% of the
day's high, price over the session VWAP (2% slack), 07:00-16:00 New York, the stock on the Momentum list when the
heads-up comes (3 minutes before the close). The buy is a limit at the projected EMA 7 + 0.5% for 60 minutes; the
account takes one position a stock, 3 waiting buys, 6 fills and 3 stops a day.

Candles: Yahoo's 5-minute ones (extended hours, 60 trading days back; no volume before the open, so the dollars, the
day's gain and the VWAP come from our own list rows). They agree with TWS's: part `tws` compares them. A second path,
our own list prices every ~20 s while the stock is on the list, checks the fills. 0.6% is taken off each trade.
NOT in it: the helper's 2% spread limit and its red-delta check (no history of either).

  psql ... -f export-list-rows.sql | gzip > data/list_rows.csv.gz          (edit its dates; several files are fine)
  python3 t2_full_list_study.py data/list_rows*.csv.gz --fetch             (Yahoo's candles into data/yahoo5m; adds new days)
  python3 t2_full_list_study.py data/list_rows*.csv.gz [--part verdict,refused,exits,targets,filters,control,byhand,tws]
"""
import argparse
import array
import bisect
import collections
import csv
import datetime
import glob
import gzip
import json
import multiprocessing
import os
import pickle
import random
import statistics
import time
import urllib.error
import urllib.request
import zlib
from concurrent.futures import ThreadPoolExecutor
from zoneinfo import ZoneInfo

ET = ZoneInfo('America/New_York')
HERE = os.path.dirname(os.path.abspath(__file__))
YAHOO, INDEX = os.path.join(HERE, 'data', 'yahoo5m'), os.path.join(HERE, 'data', 't2_index')
LOGS = os.path.join(HERE, *['..'] * 5, 'tools', 'tws-bridge', 'logs')
TUNED = '2026-11-30'          # the script's 2T filters were chosen on 11-30 .. 12-21; the days before are unseen
SHARDS, FEE = 48, 0.6
GRADES = {g: i for i, g in enumerate(['D', 'C-', 'C', 'C+', 'B-', 'B', 'B+', 'A-', 'A', 'A+'])}


def at(day, h, m=0):
    y, mo, d = map(int, day.split('-'))
    return int(datetime.datetime(y, mo, d, h, m, tzinfo=ET).timestamp())


# ---------------------------------------------------------------- the data

def index_file(path):
    """One export, cut into shards by ticker: {ticker: {New York day: [ts, price, volume, chg, vwap, grade, float]}}."""
    name = os.path.basename(path).split('.')[0]
    marks = [os.path.join(INDEX, f'{name}.{i}.pkl') for i in range(SHARDS)]
    if all(os.path.exists(m) and os.path.getmtime(m) > os.path.getmtime(path) for m in marks):
        return
    shards, day_of = [collections.defaultdict(dict) for _ in range(SHARDS)], {}
    with gzip.open(path, 'rt') as f:
        head = next(f).strip().split(',')
        while head[0] != 'ticker':                    # psql prints a line for each SET before the export
            head = next(f).strip().split(',')
        ix = {k: i for i, k in enumerate(head)}
        for r in csv.reader(f):
            t, tk = int(r[ix['ts']]), r[ix['ticker']]
            hour = t // 3600
            if hour not in day_of:
                d = datetime.datetime.fromtimestamp(hour * 3600, ET)
                day_of[hour] = d.strftime('%Y-%m-%d') if d.weekday() < 5 else None
            day = day_of[hour]
            if day is None:
                continue
            days = shards[zlib.crc32(tk.encode()) % SHARDS][tk]
            a = days.get(day)
            if a is None:
                a = days[day] = [array.array('q'), array.array('d'), array.array('q'), array.array('f'), array.array('d'), array.array('b'),
                                 float(r[ix['float_m']] or 0)]
            a[0].append(t); a[1].append(float(r[ix['price']])); a[2].append(int(r[ix['volume']] or 0))
            a[3].append(float(r[ix['chg']] or 0)); a[4].append(float(r[ix['vwap']] or 0)); a[5].append(GRADES.get(r[ix['grade']], -1))
    os.makedirs(INDEX, exist_ok=True)
    for i, mark in enumerate(marks):
        with open(mark, 'wb') as f:
            pickle.dump(dict(shards[i]), f, protocol=5)


def shard(i):
    out = {}
    for p in sorted(glob.glob(os.path.join(INDEX, f'*.{i}.pkl'))):
        with open(p, 'rb') as f:
            for tk, days in pickle.load(f).items():
                for day, a in days.items():
                    have = out.setdefault(tk, {}).get(day)
                    if have is None:
                        out[tk][day] = a
                    else:
                        for x, y in zip(have[:6], a[:6]):
                            x.extend(y)
    for days in out.values():
        for a in days.values():
            order = sorted(range(len(a[0])), key=a[0].__getitem__)
            for j in range(6):
                a[j] = array.array(a[j].typecode, [a[j][q] for q in order])
    return out


def yahoo(tk):
    """Yahoo's 5m candles of 04:00-20:00 New York, Monday to Friday: (t, o, h, l, c, v, day, minute of the day)."""
    p = os.path.join(YAHOO, f'{tk}.json.gz')
    if not os.path.exists(p):
        return []
    with gzip.open(p, 'rt') as f:
        rows = json.load(f) or []
    return session(r for r in rows if r[0] % 300 == 0 and r[4] > 0)


def session(rows):
    out, hours = [], {}
    for t, o, h, l, c, v in rows:
        k = t // 3600
        if k not in hours:
            d = datetime.datetime.fromtimestamp(k * 3600, ET)
            hours[k] = (d.strftime('%Y-%m-%d'), d.hour * 60) if d.weekday() < 5 and 4 <= d.hour < 20 else None
        if hours[k]:
            out.append((t, o, h, l, c, v, hours[k][0], hours[k][1] + t % 3600 // 60))
    return out


def merged(old, new):
    """Yahoo keeps 60 trading days: the days before its window stay as they were saved, brought to its scale when a split came since."""
    have = {r[0]: r[4] for r in old}
    common = [r[4] / have[r[0]] for r in new if have.get(r[0])][:50]
    k = statistics.median(common) if common else 1.0
    k = 1.0 if .98 < k < 1.02 else k
    return [[r[0], *(x * k for x in r[1:5]), r[5]] for r in old if r[0] < new[0][0]] + new


def fetch(need):
    """need: ticker -> when its last list day closed. A file saved after that is up to date. About 4 requests a second."""
    os.makedirs(YAHOO, exist_ok=True)
    file = lambda t: os.path.join(YAHOO, f'{t}.json.gz')
    want = [t for t in sorted(need) if not os.path.exists(file(t)) or os.path.getmtime(file(t)) < need[t]]
    hold, failed = [0.0], []

    def one(tk):
        p = file(tk)
        url = f'https://query1.finance.yahoo.com/v8/finance/chart/{tk.replace(".", "-")}?interval=5m&range=60d&includePrePost=true'
        for tries in range(4):
            time.sleep(max(0.0, hold[0] - time.time()) + 1)
            rows = None
            try:
                with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=25) as r:
                    res = (json.load(r)['chart'].get('result') or [None])[0]
                if res and res.get('timestamp'):
                    q = res['indicators']['quote'][0]
                    rows = [(t, o, h, l, c, v or 0) for t, o, h, l, c, v in zip(res['timestamp'], q['open'], q['high'], q['low'], q['close'], q['volume'])
                            if None not in (o, h, l, c)]
            except urllib.error.HTTPError as e:
                if e.code == 429:
                    hold[0] = time.time() + 30 * (tries + 1)
                if e.code != 404:
                    continue
            except OSError:
                continue
            if os.path.exists(p):
                with gzip.open(p, 'rt') as f:
                    old = json.load(f) or []
                rows = merged(old, rows) if old and rows else old or rows
            with gzip.open(p + '.tmp', 'wt') as f:
                json.dump(rows, f)
            os.rename(p + '.tmp', p)
            return
        failed.append(tk)
    print(f'Yahoo: {len(want)} tickers to ask for')
    with ThreadPoolExecutor(8) as ex:
        list(ex.map(one, want))
    print('no answer for:', failed)


# ---------------------------------------------------------------- the rule

def quarter_hours(rows):
    out = []
    for i, (t, o, h, l, c, v, day, mins) in enumerate(rows):
        k = t // 900 * 900
        if not out or out[-1]['t'] != k:
            out.append(dict(t=k, day=day, mins=mins // 15 * 15, o=o, h=h, l=l, c=c, usd=c * v, i0=i))
        else:
            b = out[-1]
            b['h'], b['l'], b['c'], b['usd'] = max(b['h'], h), min(b['l'], l), c, b['usd'] + c * v
        out[-1]['i1'] = i + 1
    return out


def ema(closes, n):
    """Seeded with the mean of the first n, as ta.ema and the helper do."""
    out = [None] * len(closes)
    if len(closes) >= n:
        e = out[n - 1] = sum(closes[:n]) / n
        for i in range(n, len(closes)):
            e = out[i] = closes[i] * 2 / (n + 1) + e * (n - 1) / (n + 1)
    return out


def project(e1, e2, o):
    """computeProjectedEma: candle #3's EMA 7 from its open, with candle #2's rise added (6% at most), never over the open."""
    now = e1 * .75 + o * .25
    return min(max(now, e1 + min(max(0.0, e1 - e2), e1 * .06)), max(now, o * .999))


def closes_of_day(rows, day):
    """Every 15m close of the day with the readings the rule asks for; `two` = the two touches, `clean` = v69's candle #1."""
    b = quarter_hours(rows)
    f, s = ema([x['c'] for x in b], 7), ema([x['c'] for x in b], 20)
    high, first = 0.0, next((i for i, x in enumerate(b) if x['day'] == day), len(b))
    for i in range(first, len(b)):
        c2 = b[i]
        if c2['day'] != day:
            break
        high = max(high, c2['h'])
        if i < 21 or b[i - 2]['day'] != day or None in (f[i - 2], s[i - 1]):
            continue
        c1, c0 = b[i - 1], b[i - 2]
        touch = lambda c, e: c['l'] <= e * 1.025 and c['c'] >= e
        yield dict(t=c2['t'] + 900, mins=c2['mins'] + 15, e2=f[i], e1=f[i - 1], s2=s[i], slope=(f[i] / f[i - 1] - 1) * 100, slope1=(f[i - 1] / f[i - 2] - 1) * 100,
                   off=(high - f[i]) / high * 100, px=c2['c'], o2=c2['o'], usd=(c1['usd'] + c2['usd']) / 1000, up=f[i] > s[i], i1=c2['i1'],
                   two=f[i] > f[i - 1] and f[i] > s[i] and touch(c1, f[i - 1]) and touch(c2, f[i]),
                   clean=c0['c'] >= f[i - 2] and f[i - 1] > s[i - 1] and c1['o'] >= f[i - 1])


RULES = collections.OrderedDict([('clean', 'v69: a clean candle #1'), ('cap', 'v70: slope under 5%'), ('c1', 'v71: candle #1 slope from 1%'), ('slope', 'slope from 2%'),
                                 ('usd', '$150K in the two candles'), ('gain', 'up 15% on the day'), ('off', 'EMA 7 within 18% of the high'), ('vwap', 'price over the VWAP (-2%)')])


HAND = {'cap', 'off', 'vwap'}     # script v72: a 2T that fails only among these is for the operator's eyes (amber, `t2h`)


def fails(s):
    ok = dict(clean=s['clean'], cap=s['slope'] < 5, c1=s['slope1'] >= 1, slope=s['slope'] >= 2, usd=s['usd'] >= 150, gain=s['gain'] >= 15, off=s['off'] <= 18, vwap=s['over_vwap'])
    return [k for k in RULES if not ok[k]]


def play(path, limit, tp, sl, until, thru=0.0, slip=0.0, flat=None, be=None, trail=None, firm=False):
    """The buy fills at the first candle that reaches the limit; a candle that reaches the stop and the target is the stop.
    `firm`: the target counts only once a candle opens or closes over it, so a lone print does not fill it."""
    if not path or path[0][1] < limit * .97:          # the helper's anti-knife check
        return None
    k = next((i for i, c in enumerate(path) if c[0] >= until or c[3] <= limit * (1 - thru / 100)), None)
    if k is None or path[k][0] >= until:
        return None
    t0, o, h, l, c = path[k]
    fill = min(o, limit)
    target, stop, best = fill * (1 + tp / 100), fill * (1 - sl / 100), max(fill, c)
    done = lambda kind, px, t: dict(kind=kind, ret=(px / fill - 1) * 100 - (slip if kind == 'stop' else 0) - FEE, ft=t0, xt=t)
    if l <= stop:
        return done('stop', stop, t0)
    if c >= target:
        return done('target', target, t0)
    for t, o, h, l, c in path[k + 1:]:
        if flat is not None and t >= flat:
            return done('sold at the time', o, t)
        if l <= stop:
            return done('stop' if stop < fill else 'raised stop', min(o, stop), t)
        if (max(o, c) if firm else h) >= target:
            return done('target', max(o, target), t)
        best = max(best, h)
        if be and best >= fill * (1 + be / 100):
            stop = max(stop, fill)
        if trail and best >= fill * (1 + trail[0] / 100):
            stop = max(stop, best * (1 - trail[1] / 100))
    return done('open at the end', path[-1][4], path[-1][0])


# ---------------------------------------------------------------- the account

ALL = dict(max_wait=99, max_trades=99, max_stops=0, per_ticker=99)      # every signal bought, for judging a filter


def two_a_day(sig):
    """The script sends two strong 2Ts a day per stock."""
    n, out = collections.Counter(), []
    for s in sorted(sig, key=lambda s: (s['t'], s['ticker'])):
        n[s['day'], s['ticker']] += 1
        if n[s['day'], s['ticker']] <= 2:
            out.append(s)
    return out


def account(sig, tp=25, sl=8, off=0.5, wait=60, max_wait=3, max_trades=6, per_ticker=2, max_stops=3, end=16, flat=None, path='path', **how):
    """The helper's rails in time order: one position a stock, the waiting places, the fills and the stops that end the day."""
    trades, by_day, held = [], collections.defaultdict(list), {}
    for s in sig:
        by_day[s['day']].append(s)

    def day_over(orders):
        stops = sorted(x['r']['xt'] for x in orders if x['r'] and x['r']['kind'] == 'stop')
        fills = sorted(x['r']['ft'] for x in orders if x['r'])
        return min(stops[max_stops - 1] if max_stops and len(stops) >= max_stops else 9e18, fills[max_trades - 1] if len(fills) >= max_trades else 9e18)
    for day in sorted(by_day):
        orders, close = [], at(day, end)
        for s in sorted(by_day[day], key=lambda s: (s['t'], s['ticker'])):
            t, mine = s['t'], [x for x in orders if x['s']['ticker'] == s['ticker']]
            waits = lambda x: x['until'] > t and not (x['r'] and x['r']['ft'] <= t)
            filled = lambda x: x['r'] and x['r']['ft'] <= t
            if t >= close or day_over(orders) <= t or held.get(s['ticker'], 0) > t or any(map(waits, mine)) or sum(1 for x in mine if filled(x)) >= per_ticker \
                    or sum(1 for x in orders if waits(x)) >= max_wait or not s[path]:
                continue
            until = min(t + wait * 60, close)
            r = play(s[path], project(s['e2'], s['e1'], s[path][0][1]) * (1 + off / 100), tp, sl, until, flat=at(day, *flat) if flat else None, **how)
            orders.append(dict(s=s, until=until, r=r))
            if r:
                held[s['ticker']] = r['xt']
        while True:                                   # a buy still waiting when the day ended was cancelled: its fill never was
            cut = day_over(orders)
            late = [x for x in orders if x['r'] and x['r']['ft'] > cut]
            if not late:
                break
            max(late, key=lambda x: x['r']['ft'])['r'] = None
        trades += [dict(x['r'], s=x['s'], day=day) for x in orders if x['r']]
    return trades


unseen, tuned = (lambda x: x['day'] < TUNED), (lambda x: x['day'] >= TUNED)


def avg(v):
    return sum(v) / len(v) if v else 0.0


def pf(v):
    lost = -sum(x for x in v if x <= 0)
    return sum(x for x in v if x > 0) / lost if lost else 99.0


def short(tr, f=lambda x: True):
    v = [x['ret'] for x in tr if f(x)]
    return f'{avg(v):+.2f}% ({len(v)})' if v else '-'


def interval(tr, n=2000):
    """90% of the averages when whole days are drawn again, and how often the average is not over zero."""
    days = collections.defaultdict(list)
    for x in tr:
        days[x['day']].append(x['ret'])
    keys, rnd = list(days), random.Random(1)
    m = sorted(avg([r for k in rnd.choices(keys, k=len(keys)) for r in days[k]]) for _ in range(n))
    return m[n // 20], m[-n // 20], sum(x <= 0 for x in m) / n


def line(name, tr, wide=44):
    v = [x['ret'] for x in tr]
    if not v:
        return f'{name:<{wide}} no trades'
    lo, hi, p = interval(tr, 600)
    return (f'{name:<{wide}} {len(v):4d} trades {100 * sum(x > 0 for x in v) / len(v):3.0f}% win {avg(v):+.2f}% PF {pf(v):.2f} ${5 * sum(v):+6.0f}'
            f' | {lo:+.1f}..{hi:+.1f} | unseen {short(tr, unseen)} tuned {short(tr, tuned)}')


# ---------------------------------------------------------------- one shard of the list

def work(i):
    """-> the two-touch signals on the list, every other 15m close on the list (the control), and the stock-days that could signal."""
    sig, moments, could = [], [], []
    for tk, days in shard(i).items():
        if not any(c >= 10 for a in days.values() for c in a[3]):
            continue
        y = yahoo(tk)
        starts = [r[0] for r in y]
        for day, (T, P, V, G, W, Q, flt) in days.items():
            if max(G) < 10:
                continue
            o, close = at(day, 7), at(day, 16)
            if len({t // 900 for t, g in zip(T, G) if o <= t < close and g >= 12}) >= 3:
                could.append((day, tk))
            rows = y[bisect.bisect_left(starts, at(day, 0) - 7 * 86400):bisect.bisect_left(starts, at(day, 20))]
            for s in closes_of_day(rows, day):
                t = s['t']
                j = bisect.bisect_right(T, t - 170) - 1      # the heads-up: on the list in the cycle before it?
                if not 420 < s['mins'] <= 960 or j < 0 or t - 170 - T[j] > 45:
                    continue
                n = bisect.bisect_right(T, t) - 1
                if G[n] < 10:
                    continue
                k = max(bisect.bisect_left(T, t - 1800), 1)
                usd, high_v = 0.0, V[k - 1]                  # Finviz's day volume, each step up over the two candles at its price
                for q in range(k, n + 1):
                    if V[q] > high_v:
                        usd, high_v = usd + (V[q] - high_v) * P[q], V[q]
                s.update(day=day, ticker=tk, usd=max(usd / 1000, s['usd']), gain=G[n], over_vwap=not W[n] or P[n] >= W[n] * .98, grade=Q[j], float_m=flt, listed=t - T[0],
                         since_high=t - T[max(range(n + 1), key=P.__getitem__)])
                p = bisect.bisect_left(starts, t)
                bad = fails(s)
                keep = s['two'] and (len(bad) <= 1 or set(bad) <= HAND)
                trend = s['up'] and s['px'] >= s['e2'] and s['gain'] >= 15 and s['usd'] >= 150
                if not keep and not trend:
                    continue
                path = [r[:5] for r in y[p:p + 1920]]
                if path and path[0][0] - t > 3600:
                    path = []
                if trend and path:
                    r = play(path, project(s['e2'], s['e1'], path[0][1]) * 1.005, 25, 8, min(t + 3600, close))
                    if r:
                        moments.append(dict(day=day, ret=r['ret'], live=s['two'] and not bad, two=s['two'], slope=s['slope'], slope1=s['slope1'], off=s['off'], mins=s['mins'], px=P[n],
                                            usd=s['usd'], gain=s['gain'], grade=s['grade']))
                if keep:
                    s.update(bad=bad, path=path, path2=list_path(T, P, t, s['px'] / P[n], path))
                    sig.append(s)
    return sig, moments, could


def list_path(T, P, t, scale, path):
    """Our own prices as minutes while the list has the stock, then Yahoo's; brought to Yahoo's scale when a split lies between."""
    scale = 1.0 if .93 < scale < 1.07 else scale
    out = []
    for q in range(bisect.bisect_left(T, t + 5), len(T)):
        k, p = T[q] // 60 * 60, P[q] * scale
        if out and k - out[-1][0] > 600:
            break
        if out and out[-1][0] == k:
            x = out[-1]
            out[-1] = (k, x[1], max(x[2], p), min(x[3], p), p)
        else:
            out.append((k, p, p, p, p))
    return out + [r for r in path if r[0] > out[-1][0]] if out else path


# ---------------------------------------------------------------- the parts

SIG, LIVE = [], []


def verdict(could):
    print('\n1. THE LIVE SETTINGS ON THE WHOLE LIST   (average a trade; 90% interval of it over days)')
    print(f'   {len({s["day"] for s in SIG})} trading days, {len(LIVE)} live-rule signals of stocks on the list')
    tr = account(LIVE)
    print('  ', line('Yahoo candles', tr))
    print('  ', line('our list prices, then Yahoo', account(LIVE, path='path2')))
    lo, hi, p = interval(tr)
    print(f'   the average {avg([x["ret"] for x in tr]):+.2f}%, 90% {lo:+.2f}..{hi:+.2f}, not over zero in {100 * p:.0f}% of the draws; the exits:', dict(collections.Counter(x['kind'] for x in tr)))
    for a, b in (('2026-10-22', '2026-11-10'), ('2026-11-11', '2026-11-27'), ('2026-11-30', '2026-12-09'), ('2026-12-10', '2026-12-21')):
        v = [x['ret'] for x in tr if a <= x['day'] <= b]
        print(f'      {a[5:]}..{b[5:]}  {len(v):3d} trades {100 * sum(x > 0 for x in v) / max(1, len(v)):3.0f}% win {avg(v):+.2f}% PF {pf(v):.2f} ${5 * sum(v):+.0f}')
    for nm, f in (('unseen', unseen), ('tuned', tuned)):
        v = [x['ret'] for x in tr if f(x)]
        print(f'      {nm:<13} {len(v):3d} trades {100 * sum(x > 0 for x in v) / max(1, len(v)):3.0f}% win {avg(v):+.2f}% PF {pf(v):.2f} ${5 * sum(v):+.0f}')
    night = [x for x in tr if x['xt'] >= at(x['day'], 20)]
    print(f'   held past the day: {len(night)}, {short(night)}, the worst {min(x["ret"] for x in night):.1f}%, the longest {max(x["xt"] - x["ft"] for x in night) / 86400:.0f} days')
    total = peak = fall = 0.0
    for day in sorted({x['day'] for x in tr}):
        total += 5 * sum(x['ret'] for x in tr if x['day'] == day)
        peak = max(peak, total)
        fall = min(fall, total - peak)
    print(f'   the deepest fall of the running total: ${fall:.0f}')
    sd = statistics.pstdev(x['ret'] for x in tr)
    print(f'   a trade varies by {sd:.0f}%: after 40 trades the average is known to +-{1.645 * sd / 40 ** .5:.1f}%, telling {avg([x["ret"] for x in tr]):+.1f}% from zero takes'
          f' {(1.645 * sd / avg([x["ret"] for x in tr])) ** 2:.0f}')
    files = {(os.path.basename(os.path.dirname(p)), os.path.basename(p)[:-5]) for p in glob.glob(os.path.join(LOGS, 'candles', '*', '*.json'))}
    c = [x for x in could if TUNED <= x[0] <= '2026-12-21']
    print(f'   the tuned days: {len(c)} list stock-days up 12%+ for 3+ quarter-hours, {sum(x in files for x in c)} of them with a candle file')


def refused():
    print('\n2. WHAT EACH FILTER REFUSES   (2Ts that fail that filter alone, every one bought; a good filter refuses losers)')
    whole = lambda tr: f'{short(tr)} ${5 * sum(x["ret"] for x in tr):+.0f}'
    print('  ', f'{"the live rule, every signal":<40}', short(account(LIVE, **ALL), unseen), '| tuned', short(account(LIVE, **ALL), tuned), '| the account', whole(account(LIVE)), 'list prices', whole(account(LIVE, path='path2')))
    for k, nm in RULES.items():
        tr = account([s for s in SIG if s['bad'] == [k]], **ALL)
        without = two_a_day([s for s in SIG if s['bad'] in ([], [k])])
        print('  ', f'{nm:<40}', short(tr, unseen), '| tuned', short(tr, tuned), '| the account without it', whole(account(without)), 'list prices', whole(account(without, path='path2')))


VARIATIONS = [('LIVE +25 / -8', {})] + [(f'+{a} / -{b}', dict(tp=a, sl=b)) for a, b in ((10, 8), (12, 6), (15, 5), (15, 8), (20, 8), (30, 8), (40, 8), (60, 8), (25, 5), (25, 6), (25, 10), (25, 12))]
VARIATIONS += [('sold at 15:55', dict(flat=(15, 55))), ('sold at 19:55', dict(flat=(19, 55))), ('stop to the entry at +8%', dict(be=8)), ('stop to the entry at +12%', dict(be=12)),
               ('trail 10% from +12%', dict(trail=(12, 10))), ('no target, trail 12% from +10%', dict(tp=999, trail=(10, 12))), ('no target, trail 15% from +15%', dict(tp=999, trail=(15, 15)))]
VARIATIONS += [(f'limit at the projected EMA {o:+d}%', dict(off=o)) for o in (-2, -1, 0, 1, 2)] + [(f'waits {w} minutes', dict(wait=w)) for w in (15, 30, 120)]
VARIATIONS += [('no buys from 14:00', dict(end=14)), ('no buys from 13:00', dict(end=13)), ('no buys from 15:00', dict(end=15)), ('no buys from 14:00, target +30', dict(end=14, tp=30)),
               ('no 3-stop cut', dict(max_stops=0)), ('2-stop cut', dict(max_stops=2)), ('one a stock', dict(per_ticker=1)), ('10 fills, 6 waiting', dict(max_trades=10, max_wait=6)),
               ('fills need a trade 0.5% under the limit', dict(thru=.5)), ('stops slip 1.5%', dict(slip=1.5))]


def one_variation(v):
    return line(v[0], account(LIVE, **v[1])) + ' || list prices ' + (lambda t: f'{short(t)} unseen {short(t, unseen)} tuned {short(t, tuned)}')(account(LIVE, path='path2', **v[1]))


def exits(pool):
    print('\n3. THE EXIT, THE ENTRY, THE CAPS   (one thing changed at a time, the account rules on)')
    for r in pool.imap(one_variation, VARIATIONS):
        print('  ', r)


def one_target(v):
    path, firm, tp = v
    key = lambda x: (x['day'], x['s']['ticker'], x['s']['t'])
    base = {key(x): x['ret'] for x in account(LIVE, path=path, firm=firm, **ALL)}
    pairs = [dict(day=x['day'], ret=x['ret'] - base[key(x)]) for x in account(LIVE, path=path, firm=firm, tp=tp, **ALL) if key(x) in base]
    tr = account(LIVE, path=path, firm=firm, tp=tp)
    r, (lo, hi, _) = sorted(x['ret'] for x in tr), interval(pairs, 1000)
    return (f'+{tp}%'.ljust(6) + f'{len(r):4d} trades {100 * sum(x > 0 for x in r) / len(r):3.0f}% win {avg(r):+.2f}% PF {pf(r):.2f} ${5 * sum(r):+6.0f}, without the best 3 ${5 * sum(r[:-3]):+6.0f}'
            f' | unseen {short(tr, unseen)} tuned {short(tr, tuned)}, to 11-10 {short(tr, lambda x: x["day"] <= "2026-11-10")} | held {avg([x["xt"] - x["ft"] for x in tr]) / 86400:.1f} days | against +25% on the same signals {avg([x["ret"] for x in pairs]):+.2f}% ({lo:+.2f}..{hi:+.2f})')


def targets(pool):
    print('\n3b. HOW FAR SHOULD THE TARGET BE?   (stop -8%; "firm" = a candle has to open or close over the target)')
    todo = [(path, firm, tp) for path in ('path', 'path2') for firm in (False, True) for tp in (20, 25, 30, 40, 50, 60, 80, 100)]
    for (path, firm, tp), text in zip(todo, pool.map(one_target, todo, chunksize=1)):
        if tp == 20:
            print(f'   {"Yahoo candles" if path == "path" else "our list prices"}{", firm" if firm else ""}')
        print('     ', text)


SPLITS = [('before 09:30', lambda s: s['mins'] <= 570), ('09:30-11:30', lambda s: 570 < s['mins'] <= 690), ('11:30-14:00', lambda s: 690 < s['mins'] <= 840), ('from 14:00', lambda s: s['mins'] > 840),
          ('price under $1', lambda s: s['px'] < 1), ('price $1-3', lambda s: 1 <= s['px'] < 3), ('price $3-10', lambda s: 3 <= s['px'] < 10), ('price from $10', lambda s: s['px'] >= 10),
          ('0-10% off the high', lambda s: s['off'] <= 10), ('10-14% off the high', lambda s: 10 < s['off'] <= 14), ('14-18% off the high', lambda s: s['off'] > 14),
          ('up 15-30%', lambda s: s['gain'] < 30), ('up 30-60%', lambda s: 30 <= s['gain'] < 60), ('up 60%+', lambda s: s['gain'] >= 60),
          ('$150-500K', lambda s: s['usd'] < 500), ('$500K-2M', lambda s: 500 <= s['usd'] < 2000), ('$2M+', lambda s: s['usd'] >= 2000),
          ('slope 2-3%', lambda s: s['slope'] < 3), ('slope 3-5%', lambda s: s['slope'] >= 3), ('candle #1 slope 1-2%', lambda s: s['slope1'] < 2), ('candle #1 slope 2%+', lambda s: s['slope1'] >= 2),
          ('slope rising', lambda s: s['slope'] > s['slope1']), ('slope easing', lambda s: s['slope'] <= s['slope1']), ('candle #2 opened over the EMA', lambda s: s['o2'] >= s['e2']),
          ('candle #2 opened under it', lambda s: s['o2'] < s['e2']), ('the high under 1 h ago', lambda s: s['since_high'] < 3600), ('the high 1 h+ ago', lambda s: s['since_high'] >= 3600),
          ('listed under 2 h', lambda s: s['listed'] < 7200), ('listed 2 h+', lambda s: s['listed'] >= 7200), ('float under 5M', lambda s: 0 < s['float_m'] < 5),
          ('float 5-20M', lambda s: 5 <= s['float_m'] < 20), ('float 20M+', lambda s: s['float_m'] >= 20), ('EMA 7 0-5% over EMA 20', lambda s: s['e2'] < s['s2'] * 1.05),
          ('EMA 7 5-12% over EMA 20', lambda s: s['s2'] * 1.05 <= s['e2'] < s['s2'] * 1.12), ('EMA 7 12%+ over EMA 20', lambda s: s['e2'] >= s['s2'] * 1.12),
          ('close under 9% over EMA 7', lambda s: s['px'] < s['e2'] * 1.09), ('close 9%+ over EMA 7', lambda s: s['px'] >= s['e2'] * 1.09),
          ('grade A, A+', lambda s: s['grade'] >= 8), ('grade A- or lower', lambda s: 0 <= s['grade'] < 8)]


def filters():
    print('\n4. WOULD ANOTHER FILTER HELP?   (every signal bought, split by one reading; a filter must help in both columns)')
    tr = account(LIVE, **ALL)
    base = [avg([x['ret'] for x in tr if f(x)]) for f in (unseen, tuned)]
    effect = []
    for nm, f in SPLITS:
        a, b = ([x['ret'] for x in tr if g(x) and f(x['s'])] for g in (unseen, tuned))
        print(f'   {nm:<32} unseen {avg(a):+6.2f}% ({len(a):3d})   tuned {avg(b):+6.2f}% ({len(b):3d})')
        if len(a) >= 8 and len(b) >= 8:
            effect.append((avg(a) - base[0], avg(b) - base[1]))
    x, y = zip(*effect)
    print(f'   {len(effect)} splits with 8+ trades on both sides: their effect in one period against the other correlates {statistics.correlation(x, y):+.2f},'
          f' the same sign in {sum(p * q > 0 for p, q in effect)}')


def control(moments):
    print('\n5. IS IT THE PATTERN?   (the same stocks, order and exits at every 15m close of a rising trend, without the caps)')
    trend = lambda m: 2 <= m['slope'] < 5 and m['slope1'] >= 1 and m['off'] <= 18
    for nm, f in (('any close over a higher EMA 7 than EMA 20', lambda m: True), ('  + the 2T\'s slopes, near the high, no two touches', lambda m: trend(m) and not m['two']), ('  + the two touches: the 2T', lambda m: m['live'])):
        a, b = ([m['ret'] for m in moments if g(m) and f(m)] for g in (unseen, tuned))
        print(f'   {nm:<52} unseen {avg(a):+.2f}% PF {pf(a):.2f} ({len(a)})   tuned {avg(b):+.2f}% PF {pf(b):.2f} ({len(b)})')
    print('   the clock and the size on the trend moments that are NOT a 2T:')
    other = [m for m in moments if not m['two'] and 1.5 <= m['slope'] < 5 and m['off'] <= 25]
    for nm, f in (('until 14:00', lambda m: m['mins'] <= 840), ('from 14:00', lambda m: m['mins'] > 840), ('under $1M in 30 minutes', lambda m: m['usd'] < 1000), ('$1M+', lambda m: m['usd'] >= 1000),
                  ('price under $1', lambda m: m['px'] < 1), ('price from $1', lambda m: m['px'] >= 1)):
        print(f'   {nm:<32} unseen', short(other, lambda m: unseen(m) and f(m)), '| tuned', short(other, lambda m: tuned(m) and f(m)))


def race(s, up=20, down=8, hours=3):
    """From the price at candle #2's close: which comes first, +up% or -down%? None = neither within the hours."""
    o = s['path'][0][1]
    for t, _, h, l, _ in s['path']:
        if t >= s['t'] + hours * 3600:
            return None
        if l <= o * (1 - down / 100):
            return False
        if h >= o * (1 + up / 100):
            return True
    return None


def byhand():
    print('\n6. THE 2T BY HAND   (script v72: green but for a steep EMA, the distance below the high or the VWAP; every one, without the caps)')
    days = len({s['day'] for s in SIG})
    for nm, group in (('green 2T', [s for s in SIG if not s['bad']]), ('by hand', [s for s in SIG if s['bad'] and set(s['bad']) <= HAND])):
        group = [s for s in group if s['path'] and s['mins'] < 960]
        first = [race(s) for s in group]
        print(f'   {nm}: {len(group)}, {len(group) / days:.1f} a day; within 3 hours of the close +20% comes first in {100 * first.count(True) / len(group):.0f}%, -8% first in {100 * first.count(False) / len(group):.0f}%')
        for path in ('path', 'path2'):
            for what, wait, late in (('EMA limit, 60 min (the plan)', 60, 0), ('bought at once', 5, 0), ('halfway limit, 10 min', 10, 0), ('halfway limit placed 2 min late', 10, 2)):
                out = []
                for tp, sl in ((25, 8), (60, 8), (15, 10)):
                    tr = []
                    for s in group:
                        o = s[path][0][1]
                        e = project(s['e2'], s['e1'], o)
                        limit = {'E': e * 1.005, 'b': o * 1.0001, 'h': (o + e) / 2 * 1.005}[what[0]]
                        start = s['t'] + late * 60
                        r = play([c for c in s[path] if c[0] >= start], limit, tp, sl, min(start + wait * 60, at(s['day'], 16)))
                        if r:
                            tr.append(dict(day=s['day'], ret=r['ret']))
                    out.append(f'+{tp}/-{sl} {short(tr)}, unseen {short(tr, unseen)}, tuned {short(tr, tuned)}')
                print(f'      {"Yahoo" if path == "path" else "list "} {what:<33}', ' | '.join(out))


def tws_day(path):
    """One saved file under the documented rule and simulation: v71, the file's own last close as the day before's, marked at the file's end."""
    with open(path) as f:
        d = json.load(f)
    rows = session((r[0], r[1], r[2], r[3], r[4], r[5]) for r in d['candles'] if r[5] > 0 or r[6] > 0)
    day, out = d['day'], []
    first = next((i for i, r in enumerate(rows) if r[6] == day), None)
    if first is None:
        return out
    before = rows[first - 1][4] if first else rows[first][1]
    y = yahoo(d['ticker'])
    ty = [r[0] for r in y]
    for s in closes_of_day(rows, day):
        if not (s['two'] and s['clean'] and 2 <= s['slope'] < 5 and s['slope1'] >= 1 and s['off'] <= 18 and 420 < s['mins'] <= 960 and (s['px'] / before - 1) * 100 >= 15):
            continue
        path_ = [r[:5] for r in rows[s['i1']:]]
        if path_:
            limit = project(s['e2'], s['e1'], path_[0][1]) * 1.005
            r = play(path_, limit, 25, 8, s['t'] + 3600)
            i = bisect.bisect_left(ty, s['t'])
            q = play([x[:5] for x in y[i:] if x[0] <= path_[-1][0]], limit, 25, 8, s['t'] + 3600) if i < len(y) else None
            out.append(dict(day=day, ticker=d['ticker'], t=s['t'], tws=r, yahoo=q, usd=s['usd']))
    return out


def tws(pool):
    print('\n7. THE DOCUMENTED SAMPLE   (the saved candle files of the 16 tuned days, no dollar floor, closed where the file ends)')
    got = [x for r in pool.imap_unordered(tws_day, sorted(glob.glob(os.path.join(LOGS, 'candles', '*', '*.json'))), chunksize=40) for x in r]
    v = [x['tws']['ret'] for x in got if x['tws']]
    print(f'   {len(v)} trades {100 * sum(x > 0 for x in v) / len(v):.0f}% win {avg(v):+.2f}% PF {pf(v):.2f}   (documented: 134, 57%, +5.89%, 3.07); the exits:', dict(collections.Counter(x['tws']['kind'] for x in got if x['tws'])))
    same = sum((x['tws'] or {}).get('kind') == (x['yahoo'] or {}).get('kind') for x in got)
    print(f'   the same signals played on Yahoo\'s candles end the same way in {same} of {len(got)}')


def main():
    p = argparse.ArgumentParser(formatter_class=argparse.RawDescriptionHelpFormatter, description=__doc__)
    p.add_argument('rows', nargs='+')
    p.add_argument('--fetch', action='store_true', help='ask Yahoo for the candles that are not in data/yahoo5m yet')
    p.add_argument('--part', default='verdict,refused,exits,targets,filters,control,byhand,tws')
    p.add_argument('--procs', type=int, default=6)
    a = p.parse_args()
    parts = a.part.split(',')
    with multiprocessing.Pool(a.procs) as pool:
        pool.map(index_file, a.rows)
        if a.fetch:
            fetch({tk: at(max(up), 20) for i in range(SHARDS) for tk, days in shard(i).items() if (up := [day for day, d in days.items() if any(g >= 12 for g in d[3])])})
        got = pool.map(work, range(SHARDS), chunksize=1)
    SIG.extend(s for r in got for s in r[0])
    LIVE.extend(two_a_day([s for s in SIG if not s['bad']]))
    with multiprocessing.get_context('fork').Pool(a.procs) as pool:       # after SIG and LIVE are filled: the workers inherit them
        if 'verdict' in parts:
            verdict([x for r in got for x in r[2]])
        if 'refused' in parts:
            refused()
        if 'exits' in parts:
            exits(pool)
        if 'targets' in parts:
            targets(pool)
        if 'filters' in parts:
            filters()
        if 'control' in parts:
            control([m for r in got for m in r[1]])
        if 'byhand' in parts:
            byhand()
        if 'tws' in parts:
            tws(pool)


if __name__ == '__main__':
    main()
