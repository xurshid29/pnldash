"""The 3-minute BK by how far its close stood from the VWAP lines: a replica on the helper's TWS candles.

The operator, 2026-12-02, testing the new BK on their charts: "our new rule for the BK enter works even better if
there is vwap line (any vwap, session, monthly, yearly) is near. Too many BKs failed if vwap is too far, even if
they closed over basis".

The BKs are bk_close_study.py's (3-minute candles, basis 15, pop 10%, any BK, bought at the close of a touch candle
that closed above the basis, the POP's exit, several a stock, five a range). For each, the three VWAP lines at
that candle's close, as the script draws them:

  session  today's one-minute candles from 04:00 New York (TWS's, every session), price hlc3 x volume;
  month    the same with this month's earlier days added;
  year     the same with this year's earlier days added.

The earlier days: TradingView's own month and year lines come in every real POP and BACK alert (--real, an export
of tier_events: ticker, ts, stage, price, svwap, mvwap, yvwap, tf). A line built on earlier days is
(A + today's price x volume so far) / (B + today's volume so far), A and B the earlier days' sums: with two or more
alerts of the stock that day, A and B are fitted to TradingView's values (least squares), so the line at any minute
is TradingView's own as near as its volume and TWS's agree. With fewer, or a fit that makes no sense, the earlier
days come from TWS's candles of the day before (every session) and Yahoo's daily candles before that (hlc3 x the
day's volume, cached in data/daily/), a rougher line. Each way is checked against the alerts (the fit leaving each
alert out in turn).

The distance: the BK's close against a line, in % (above 0 = the close is over the line). "Nearest" is the line
closest either way. A rule "a line within X%" is asked before the five-a-range count, as the helper would ask it.

Usage: python3 -I -B bk_vwap_study.py <the helper's candles folder> --real <vwaps.csv>
"""
import argparse
import bisect
import csv
import datetime
import json
import os
import statistics
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', 'vwap-setup'))
import bk_close_study as bk  # noqa: E402
from bk_tf_study import load, ET, TZ  # noqa: E402

DAILY = os.path.join(HERE, 'data', 'daily')
YEAR = 2026


def daily(tk):
    """This year's daily candles from Yahoo, by New York date → (h, l, c, v); cached for a day."""
    path = os.path.join(DAILY, f'{tk}.json')
    if os.path.exists(path) and time.time() - os.path.getmtime(path) < 86400:
        return {datetime.date.fromisoformat(k): tuple(v) for k, v in json.load(open(path)).items()}
    a = int(datetime.datetime(YEAR, 1, 1, tzinfo=ET).timestamp())
    b = int(time.time())
    url = f'https://query1.finance.yahoo.com/v8/finance/chart/{tk.replace(".", "-")}?interval=1d&period1={a}&period2={b}'
    out = {}
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        res = json.load(urllib.request.urlopen(req, timeout=20))['chart']['result'][0]
        q = res['indicators']['quote'][0]
        for i, ts in enumerate(res.get('timestamp') or []):
            h, low, c, v = q['high'][i], q['low'][i], q['close'][i], q['volume'][i]
            if None not in (h, low, c, v):
                out[datetime.datetime.fromtimestamp(ts, ET).date()] = (h, low, c, float(v))
    except Exception as err:  # noqa: BLE001 — a stock Yahoo does not know has no month or year line here
        print(f'  (Yahoo: no daily candles for {tk}: {err})', file=sys.stderr)
    os.makedirs(DAILY, exist_ok=True)
    json.dump({k.isoformat(): v for k, v in out.items()}, open(path, 'w'))
    time.sleep(0.4)
    return out


class Lines:
    """The three VWAP lines of one stock-day, read at any instant (through the last one-minute candle closed by then)."""

    def __init__(self, tk, day, rows, days):
        today = [r for r in rows if r['t'].date() == day]
        self.ends, self.pv, self.v = [], [], []
        pv = v = 0.0
        for r in today:
            pv += (r['h'] + r['l'] + r['c']) / 3 * r['v']
            v += r['v']
            self.ends.append(r['t'] + datetime.timedelta(minutes=1))
            self.pv.append(pv)
            self.v.append(v)
        tws_days = {}
        for r in rows:
            d = r['t'].date()
            if d < day:
                a = tws_days.setdefault(d, [0.0, 0.0])
                a[0] += (r['h'] + r['l'] + r['c']) / 3 * r['v']
                a[1] += r['v']
        prior = {d: tuple(x) for d, x in tws_days.items() if x[1] > 0}
        for d, (h, low, c, vol) in days.items():
            if d < day and d.year == day.year and d not in prior:
                prior[d] = ((h + low + c) / 3 * vol, vol)
        self.month = [sum(x[i] for d, x in prior.items() if d.month == day.month) for i in (0, 1)]
        self.year = [sum(x[i] for x in prior.values()) for i in (0, 1)]
        self.has_days = bool(days)
        self.fitted = {'month': False, 'year': False}

    def today(self, when):
        k = bisect.bisect_right(self.ends, when) - 1
        return (None, None) if k < 0 else (self.pv[k], self.v[k])

    def fit(self, name, points, skip=None):
        """The earlier days' sums fitted to TradingView's values [(when, line)], the one at `skip` left out → (A, B) or None."""
        rows = []
        for i, (when, line_) in enumerate(points):
            pv, v = self.today(when)
            if i != skip and pv is not None and line_ > 0:
                rows.append((line_, pv, v))
        if len({round(v) for _, _, v in rows}) < 2:
            return None
        # line·B − A = pv − line·v, least squares in (A, B)
        s11 = sum(1 for _ in rows); s12 = sum(-L for L, _, _ in rows); s22 = sum(L * L for L, _, _ in rows)
        r1 = sum(-(pv - L * v) for L, pv, v in rows); r2 = sum(L * (pv - L * v) for L, pv, v in rows)
        det = s11 * s22 - s12 * s12
        if abs(det) < 1e-12:
            return None
        a = (r1 * s22 - s12 * r2) / det
        b = (s11 * r2 - s12 * r1) / det
        return (a, b) if a > 0 and b > 0 else None

    def use_fit(self, name, ab):
        if ab is not None:
            setattr(self, name, list(ab))
            self.fitted[name] = True

    def at(self, when):
        """→ (session, month, year) as of `when`, None where there is nothing yet."""
        k = bisect.bisect_right(self.ends, when) - 1
        if k < 0 or self.v[k] <= 0:
            return None, None, None
        pv, v = self.pv[k], self.v[k]
        s = pv / v
        m = (self.month[0] + pv) / (self.month[1] + v)
        y = (self.year[0] + pv) / (self.year[1] + v) if self.has_days else None
        return s, m, y


def dist(price, line):
    return None if line is None or not line > 0 else (price / line - 1) * 100


def real_points(real_path):
    """(ticker, NY day) → {'session' | 'month' | 'year': [(when, TradingView's line)]} from the real alerts."""
    out = {}
    for r in csv.DictReader(open(real_path)):
        when = datetime.datetime.fromtimestamp(int(r['ts']), ET) - datetime.timedelta(seconds=5)
        pts = out.setdefault((r['ticker'], when.date()), {'session': [], 'month': [], 'year': []})
        for name, col in (('session', 'svwap'), ('month', 'mvwap'), ('year', 'yvwap')):
            if r[col]:
                pts[name].append((when, float(r[col])))
    return out


def check(points, data, lines_of):
    """The lines against TradingView's own in the real alerts: built from earlier days' candles, and fitted (each
    alert left out of its own fit) → the median gap, %, and how many within 2%."""
    gaps = {('session', 'candles'): [], ('month', 'candles'): [], ('year', 'candles'): [], ('month', 'fit'): [], ('year', 'fit'): []}
    for key, pts in points.items():
        if key not in data:
            continue
        lines_ = lines_of(key, fitted=False)
        for name, idx in (('session', 0), ('month', 1), ('year', 2)):
            for i, (when, real) in enumerate(pts[name]):
                got = lines_.at(when)[idx]
                if got:
                    gaps[(name, 'candles')].append(abs(got / real - 1) * 100)
                if name == 'session':
                    continue
                ab = lines_.fit(name, pts[name], skip=i)
                pv, v = lines_.today(when)
                if ab is not None and pv is not None:
                    gaps[(name, 'fit')].append(abs((ab[0] + pv) / (ab[1] + v) / real - 1) * 100)
    print('the lines here against TradingView\'s in the real POP and BACK alerts of these days (|gap|, %):')
    for (name, how), g in gaps.items():
        if g:
            g.sort()
            print(f'  {name:<8} {how:<8} {len(g):>5} alerts: median {statistics.median(g):.2f}%, 90th {g[int(0.9 * len(g))]:.2f}%, '
                  f'within 2%: {100 * sum(x <= 2 for x in g) / len(g):.0f}%')


def line(label, trs, days):
    pct = sorted((t['pct'] for t in trs), reverse=True)
    if not pct:
        return f'  {label:<52}{0:>6}'
    per = ' / '.join(f"{sum(4 * t['pct'] for t in trs if t['day'] == d):+.0f}" for d in days)
    return (f'  {label:<52}{len(pct):>6} {100 * sum(x > 0 for x in pct) / len(pct):>5.0f}% {statistics.fmean(pct):>+7.2f}% '
            f'{statistics.median(pct):>+7.2f}% {sum(4 * x for x in pct):>+7.0f}$ {sum(4 * x for x in pct[2:]):>+8.0f}$   {per}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('candles')
    ap.add_argument('--real', required=True)
    ap.add_argument('--all-hours', action='store_true', help="every BK 04:00-20:00 New York, no five a range, by the session line, in and out of the ranges")
    args = ap.parse_args()
    if args.all_hours:
        # 12-02, the operator's after-hours examples (FCHL, BOXL: the close far under the lines)
        bk.RANGES = ((240, 300), (300, 420), (420, 570), (570, 960), (960, 1200))
        bk.in_ranges = lambda t: 240 <= t.hour * 60 + t.minute < 1200
    data, closes = load(args.candles), bk.regular_closes(args.candles)
    days = sorted({d for _, d in data})
    cache, dailies = {}, {}
    points = real_points(args.real)

    def lines_of(key, fitted=True):
        if (key, fitted) not in cache:
            tk, day = key
            if tk not in dailies:
                dailies[tk] = daily(tk)
            lines_ = Lines(tk, day, data[key], dailies[tk])
            if fitted and key in points:
                for name in ('month', 'year'):
                    lines_.use_fit(name, lines_.fit(name, points[key][name]))
            cache[(key, fitted)] = lines_
        return cache[(key, fitted)]

    check(points, data, lines_of)
    n_fit = {name: sum(lines_of(k).fitted[name] for k in data) for name in ('month', 'year')}
    print(f"  fitted to TradingView's values: month on {n_fit['month']}, year on {n_fit['year']} of {len(data)} stock-days (the rest from candles)")

    base = dict(len=15, up=10.0, tol=0.0, wait=20)
    cands = bk.candidates(data, closes, 3, base, True)
    for c in cands:
        s, m, y = lines_of((c['tk'], c['day'])).at(c['end'])
        close = c['back']['close']
        c['d'] = {'session': dist(close, s), 'month': dist(close, m), 'year': dist(close, y)}
        known = [x for x in c['d'].values() if x is not None]
        c['near'] = min(known, key=abs) if known else None
    if args.all_hours:
        trs = bk.trades(cands, 'close', 'pop', several=True, cap=False)
        minute = lambda t: t['one'][t['k']]['t'].hour * 60 + t['one'][t['k']]['t'].minute
        inside = lambda t: 240 <= minute(t) < 300 or 420 <= minute(t) < 960
        for name, want in (('in the ranges (04:00-05:00, 07:00-16:00 New York)', inside), ('outside them (05:00-07:00, 16:00-20:00)', lambda t: not inside(t))):
            sub = [t for t in trs if want(t)]
            print(f'\n{name}: every BK, no five-a-range cap, by the session line')
            print(line('all', sub, days))
            for lo, hi, lab in ((-1e9, -20, 'the close over 20% under it'), (-20, -10, '10-20% under'), (-10, 0, '0-10% under'),
                                (0, 10, '0-10% over'), (10, 1e9, 'over 10% over')):
                print(line(lab, [t for t in sub if t['d']['session'] is not None and lo <= t['d']['session'] < hi], days))
        return
    trs = bk.trades(cands, 'close', 'pop', several=True)
    print(f"\n{len(data)} stock-days, {days[0]} → {days[-1]}; the 3m BK as built (any BK, close > basis, at the close, the POP's exit, "
          f"several a stock, five a range); $400 a trade before commission")
    head = f"  {'':<52}{'trades':>6} {'win':>6} {'avg':>8} {'median':>8} {'$400':>8} {'no best 2':>9}   " + ' / '.join(f'{d:%m-%d}' for d in days)
    print('\nthe trades by the nearest VWAP line (either way) at the BK candle\'s close')
    print(head)
    print(line('all', trs, days))
    for lo, hi in ((0, 2), (2, 5), (5, 10), (10, 20), (20, 1e9)):
        sub = [t for t in trs if t['near'] is not None and lo <= abs(t['near']) < hi]
        print(line(f'nearest line {lo}–{hi if hi < 1e9 else "…"}% away', sub, days))
    for name in ('session', 'month', 'year'):
        print(f'\nby the {name} line (the close against it; above 0 = over it)')
        print(head)
        for lo, hi in ((-1e9, 0), (0, 5), (5, 10), (10, 20), (20, 1e9)):
            sub = [t for t in trs if t['d'][name] is not None and lo <= t['d'][name] < hi]
            print(line(f'{name} {"under it" if hi == 0 else f"{lo}–{hi if hi < 1e9 else chr(8230)}% over it"}', sub, days))

    print('\nas a rule, asked before the five a range: a VWAP line within X% of the BK\'s close')
    print(head)
    print(line('no rule (as built)', trs, days))
    for x in (3, 5, 8, 10, 15, 20):
        sub = bk.trades([c for c in cands if c['near'] is not None and abs(c['near']) <= x], 'close', 'pop', several=True)
        print(line(f'any line within {x}% (either way)', sub, days))
    for x in (5, 10, 15):
        sub = bk.trades([c for c in cands if any(d is not None and 0 <= d <= x for d in c['d'].values())], 'close', 'pop', several=True)
        print(line(f'a line under the close, within {x}%', sub, days))
    for x in (5, 10):
        sub = bk.trades([c for c in cands if c['d']['session'] is not None and abs(c['d']['session']) <= x], 'close', 'pop', several=True)
        print(line(f'the session line within {x}%', sub, days))
    for x in (5, 10):
        sub = bk.trades([c for c in cands if any(d is not None and -x <= d < 0 for d in c['d'].values())], 'close', 'pop', several=True)
        print(line(f'a line over the close, within {x}%', sub, days))
    for name in ('session', 'month'):
        sub = bk.trades([c for c in cands if c['d'][name] is not None and c['d'][name] < 0], 'close', 'pop', several=True)
        print(line(f'the close under the {name} line', sub, days))
        sub = bk.trades([c for c in cands if c['d'][name] is not None and c['d'][name] >= 0], 'close', 'pop', several=True)
        print(line(f'the close over the {name} line', sub, days))

    clk = lambda x: x.astimezone(TZ).strftime('%H:%M')
    print('\nthe trades one by one (as built); times in Asia/Tashkent; the close against session / month / year')
    f = lambda v: '   —  ' if v is None else f'{v:+6.1f}%'
    for t in trs:
        d = t['d']
        print(f"    {t['day']:%m-%d} {t['tk']:<6} bk {clk(t['back']['t'])} closed {t['back']['close']:.4g} | s {f(d['session'])} m {f(d['month'])} "
              f"y {f(d['year'])} | {t['how']} at {clk(t['out'])}: {t['pct']:+.1f}%")


if __name__ == '__main__':
    main()
