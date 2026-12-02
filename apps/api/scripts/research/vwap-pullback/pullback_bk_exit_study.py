"""The real PULLBACK alerts bought when they arrive, the stop under the VWAP line they touched, the BK's exit.

The operator, 2026-12-02, with EZGO's 3m chart (blue and gray PULLBACK diamonds): "we have a pullback alerts with blue
and grey marks, I want you to measure only blue ones, with enter when alert received, and stop below the vwap, and exit
is the BK rule". Blue = a PULLBACK with fewer than 2 failed pullbacks before it on its line (the script's pbCapped, the
server's `capped`); gray = past that cap.

The alerts: tier_events, stage 'pullback', from the 1-minute alert (and the 3-minute one since 12-02), an export with
ticker, ts, tf, price, line, svwap, mvwap, yvwap, fails, touch, peak_pct, capped, on_screen, grade, chg, rv1, float_m. The candles:
Yahoo's one-minute candles of every session (the week's file, the same cache as research/ema-vwap/pop_live_study.py).

  the buy    at the open of the one-minute candle running when the alert arrived (a buy at once); an alert of the
             30-second alert that arrives in the middle of its minute (at :30) is bought at its own price instead, and
             of that minute's candle only the close is asked against the stop (its high may have come before the buy);
  the stop   under the line the PULLBACK touched as its message gave it (session, month or year VWAP; two or three
             lines together: the lowest), by `--under` % (0.5); a stop at or over the buy is no trade (no room);
  the exit   the BK's as set (the POP's numbers): a quarter at +10%, the stop to the entry once the best gain is +10%,
             the rest trailing 15% under the highest price from +10% and 20% from +30%, never down; 1% slippage on a
             stop; a trade still open at the day's last candle is valued there.

Then, at the operator's "only with momentum list with high rvol filter if possible": the blue ones on the Momentum
list at the alert (`on_screen`), by the list's RVol 1m then (`rv1`, the dashboard's, %; 12,000 is the helper's POP rule).

Each alert is its own trade (a stock's pullbacks are not limited here). Commission, an estimate as in
research/ema-vwap/floor_study.py (IBKR Pro Fixed assumed). $400 a trade.

Usage: python3 -I -B pullback_bk_exit_study.py <alerts.csv> --candles <the Yahoo cache folder>
"""
import argparse
import csv
import datetime
import json
import os
import statistics
import time
import urllib.error
import urllib.request
import zoneinfo

ET = zoneinfo.ZoneInfo('America/New_York')
TZ = zoneinfo.ZoneInfo('Asia/Tashkent')
RANGES = ((240, 300), (420, 570), (570, 960))
SLIP = 1.0
STEPS = ((10.0, 15.0), (30.0, 20.0))


def week_of(day):
    return day - datetime.timedelta(days=day.weekday())


def yahoo_week(folder, tk, mon, cached=False):
    """The week's one-minute candles [[t, o, h, l, c]] (cached; the running week fetched again once its file is an hour old,
    unless `cached`)."""
    out = os.path.join(folder, f'{tk}_{mon:%Y%m%d}.json')
    running = not cached and datetime.datetime.now(ET).date() < mon + datetime.timedelta(days=7)
    if os.path.exists(out) and not (running and time.time() - os.path.getmtime(out) > 3600):
        return json.load(open(out))
    a = datetime.datetime.combine(mon, datetime.time(0), ET)
    b = a + datetime.timedelta(days=6)
    url = (f'https://query1.finance.yahoo.com/v8/finance/chart/{tk.replace(".", "-")}?interval=1m'
           f'&period1={int(a.timestamp())}&period2={int(b.timestamp())}&includePrePost=true')
    bars = None
    for attempt in range(3):
        try:
            res = json.load(urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=20))['chart']['result'][0]
            q = res['indicators']['quote'][0]
            bars = [[t, o, h, l, c] for t, o, h, l, c in zip(res.get('timestamp') or [], q['open'], q['high'], q['low'], q['close'])
                    if None not in (o, h, l, c)]
            break
        except urllib.error.HTTPError as e:
            if e.code in (404, 422):
                bars = []
                break
        except Exception:  # noqa: BLE001
            pass
        time.sleep(2 * (attempt + 1))
    if bars is None:
        return []
    json.dump(bars, open(out, 'w'))
    time.sleep(0.3)
    return bars


def play(one, j, E, stop0):
    """The BK's exit from a buy at E at candle j's open, the first stop at stop0 → (pct, how)."""
    stop, hi, size, banked = stop0, E, 1.0, 0.0
    kind = lambda: 'stop' if stop < E * 0.9999 else ('stop at the entry' if stop <= E * 1.0001 else 'trailing stop')
    for k in range(j, len(one)):
        o, h, low = one[k][1], one[k][2], one[k][3]
        if low <= stop:
            px = min(stop, o)
            return banked + size * (px * (1 - SLIP / 100) / E - 1) * 100, kind()
        if size == 1.0 and h >= E * 1.1:
            banked, size = 0.25 * 10, 0.75
        hi = max(hi, h)
        g = (hi / E - 1) * 100
        if g >= 10:
            stop = max(stop, E)
        trail = None
        for at, pct in STEPS:
            if g >= at - 1e-9:
                trail = pct
        if trail is not None:
            stop = max(stop, hi * (1 - trail / 100))
    return banked + size * (one[-1][4] / E - 1) * 100, 'open at the end'


def play_from(one, j, E, stop0, inside):
    """`play`, or for a buy inside candle j (the alert half way through the minute): that candle's close against the stop,
    then from the next one."""
    if not inside:
        return play(one, j, E, stop0)
    if one[j][4] <= stop0:
        return (stop0 * (1 - SLIP / 100) / E - 1) * 100, 'stop'
    if j + 1 >= len(one):
        return (one[j][4] / E - 1) * 100, 'open at the end'
    return play(one, j + 1, E, stop0)


def fee(qty, px):
    return min(max(1.0, 0.005 * qty), 0.01 * qty * px)


def net(t):
    E, qty = t['E'], max(1, int(400 / t['E']))
    out = E * (1 + t['pct'] / 100)
    sells = fee(qty // 4, E * 1.1) + fee(qty - qty // 4, out) if t['how'] in ('stop at the entry', 'trailing stop') else fee(qty, out)
    return t['pct'] - 100 * (fee(qty, E) + sells) / (qty * E)


def line_value(r):
    vals = {'session': r['svwap'], 'month': r['mvwap'], 'year': r['yvwap']}
    got = [float(vals[n]) for n in r['line'].split('+') if vals.get(n)]
    return min(got) if got else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('alerts')
    ap.add_argument('--candles', required=True)
    ap.add_argument('--under', type=float, default=0.5)
    ap.add_argument('--cached', action='store_true', help='use the cached candles as they are (no fetch of the running week)')
    args = ap.parse_args()
    alerts = list(csv.DictReader(open(args.alerts)))
    weeks = {}
    trades = {u: [] for u in sorted({0.0, 0.5, 1.0, 2.0, 3.0, 5.0, args.under})}
    no_candle = no_room = other_scale = 0
    for r in alerts:
        at = datetime.datetime.fromtimestamp(int(r['ts']), ET)
        day = at.date()
        key = (r['ticker'], week_of(day))
        if key not in weeks:
            weeks[key] = yahoo_week(args.candles, r['ticker'], key[1], args.cached)
        one = [b for b in weeks[key] if datetime.datetime.fromtimestamp(b[0], ET).date() == day
               and 240 <= (lambda t: t.hour * 60 + t.minute)(datetime.datetime.fromtimestamp(b[0], ET)) < 1200]
        start = int(r['ts']) // 60 * 60
        j = next((i for i, b in enumerate(one) if b[0] >= start), None)
        L = line_value(r)
        if j is None or one[j][0] > start + 120 or L is None:
            no_candle += 1
            continue
        # Yahoo adjusts its candles for a later (reverse) split, the alert keeps the day's price: an alert whose price is not
        # within 5% of its minute's candle is on another scale (LICN 11-17: 0.0285 against 2.91) and is left out
        if not (one[j][3] * 0.95 <= float(r['price']) <= one[j][2] * 1.05):
            other_scale += 1
            continue
        inside = int(r['ts']) - start > 10
        E = float(r['price']) if inside else one[j][1]
        for u in trades:
            stop0 = L * (1 - u / 100)
            if stop0 >= E * 0.999:
                if u == args.under:
                    no_room += 1
                continue
            pct, how = play_from(one, j, E, stop0, inside)
            m = at.hour * 60 + at.minute
            trades[u].append(dict(r=r, day=day, at=at, E=E, risk=(1 - stop0 / E) * 100, pct=pct, how=how,
                                  blue=r['capped'] == 'f', line=r['line'], touch=int(r['touch'] or 0), tf=r['tf'],
                                  price=float(r['price']), in_hours=any(lo <= m < hi for lo, hi in RANGES),
                                  on_list=r['on_screen'] == 't', rv1=float(r['rv1']) if r.get('rv1') else None, grade=r.get('grade') or '',
                                  gap=(float(r['price']) / L - 1) * 100))
    days = sorted({t['day'] for t in trades[args.under]})
    print(f"{len(alerts)} PULLBACK alerts ({days[0]} → {days[-1]}), {no_candle} with no candle at the alert or no line, "
          f"{other_scale} whose price is not that of Yahoo's candle (a split since), {no_room} with the line not under the buy; "
          f"the stop {args.under}% under the line; $400 a trade")

    def row(label, trs):
        if not trs:
            return f'  {label:<44}{0:>6}'
        g = sorted((t['pct'] for t in trs), reverse=True)
        n = [net(t) for t in trs]
        return (f"  {label:<44}{len(g):>6} {100 * sum(x > 0 for x in g) / len(g):>5.0f}% {statistics.fmean(g):>+6.2f}% {statistics.median(g):>+6.2f}% "
                f"{statistics.fmean(t['risk'] for t in trs):>5.1f}% {sum(4 * x for x in g):>+8.0f}$ {sum(4 * x for x in g[5:]):>+8.0f}$ "
                f"{100 * sum(x > 0 for x in n) / len(n):>6.0f}% {sum(4 * x for x in n):>+8.0f}$")

    head = (f"  {'':<44}{'trades':>6} {'win':>6} {'avg':>7} {'median':>7} {'risk':>6} {'gross':>9} {'no best 5':>9} "
            f"{'win net':>7} {'net':>9}")
    T = trades[args.under]
    blue = [t for t in T if t['blue']]
    print('\nthe stop under the line (risk = the buy to the first stop, average)')
    print(head)
    for u, trs in trades.items():
        print(row(f"blue, the stop {u:g}% under the line{'  (as asked)' if u == args.under else ''}", [t for t in trs if t['blue']]))
    print(row('gray (past the cap), the stop as asked', [t for t in T if not t['blue']]))
    print('\nthe blue ones, split (the stop as asked)')
    print(head)
    for label, f in (('1m alert', lambda t: t['tf'] == '1'), ('3m alert (12-02)', lambda t: t['tf'] == '3'), ('30s alert', lambda t: t['tf'] == '30S'),
                     ('in the helper\'s hours', lambda t: t['in_hours']), ('outside them', lambda t: not t['in_hours']),
                     ('$0.50 and over', lambda t: t['price'] >= 0.5), ('under $0.50', lambda t: t['price'] < 0.5),
                     ('$0.50 and over, in the hours', lambda t: t['price'] >= 0.5 and t['in_hours']),
                     ('line: session', lambda t: t['line'] == 'session'), ('line: month', lambda t: t['line'] == 'month'),
                     ('line: year', lambda t: t['line'] == 'year'), ('line: two or three together', lambda t: '+' in t['line']),
                     ('touch 1', lambda t: t['touch'] == 1), ('touch 2', lambda t: t['touch'] == 2), ('touch 3+', lambda t: t['touch'] >= 3)):
        print(row(label, [t for t in blue if f(t)]))
    print('\nthe blue ones on the Momentum list, by its RVol 1m at the alert (the stop as asked)')
    print(head)
    listed = [t for t in blue if t['on_list']]
    print(row('on the list, any RVol', listed))
    print(row('off the list', [t for t in blue if not t['on_list']]))
    for x in (5000, 12000, 20000, 50000):
        sub = [t for t in listed if t['rv1'] is not None and t['rv1'] >= x]
        print(row(f'on the list, RVol 1m >= {x:,}%', sub))
        print(row(f'  …$0.50 and over, in the helper\'s hours', [t for t in sub if t['price'] >= 0.5 and t['in_hours']]))
    print(row('on the list, RVol 1m under 5,000%', [t for t in listed if t['rv1'] is not None and t['rv1'] < 5000]))
    hi = [t for t in listed if t['rv1'] is not None and t['rv1'] >= 12000]
    print('\n  on the list, RVol 1m >= 12,000%, split')
    print(head)
    for label, f in (('line: session', lambda t: t['line'] == 'session'), ('line: month', lambda t: t['line'] == 'month'),
                     ('line: year or together', lambda t: t['line'] not in ('session', 'month')),
                     ('touch 1', lambda t: t['touch'] == 1), ('touch 2+', lambda t: t['touch'] >= 2),
                     ('grade A+/A', lambda t: t['grade'] in ('A+', 'A')), ('grade B and under', lambda t: t['grade'] not in ('A+', 'A')),
                     ('the stop with 2% under the line', None)):
        if f is None:
            sub = [t for t in trades[2.0] if t['blue'] and t['on_list'] and t['rv1'] is not None and t['rv1'] >= 12000]
            print(row(label, sub))
        else:
            print(row(label, [t for t in hi if f(t)]))
    for mon in sorted({week_of(t['day']) for t in hi}):
        print(row(f'week of {mon}', [t for t in hi if week_of(t['day']) == mon]))

    # 12-02, LICN 12-01 14:22 on the operator's 10s chart: a month-line PULLBACK may fire on a candle whose low touched the
    # line and whose close ran 30% above it (the v24 trial); the alert's price against its line, %
    print('\nthe blue ones by the alert\'s price over the line it touched (the stop as asked)')
    print(head)
    for lo, hi in ((-99, 1), (1, 2), (2, 3), (3, 5), (5, 10), (10, 999)):
        print(row(f"{'under' if lo == -99 else lo}–{hi if hi < 999 else '…'}% over the line", [t for t in blue if lo <= t['gap'] < hi]))

    print('\nthe blue ones by week')
    print(head)
    for mon in sorted({week_of(t['day']) for t in blue}):
        print(row(f'week of {mon}', [t for t in blue if week_of(t['day']) == mon]))
    print('\nthe blue ones by how they ended')
    for how in ('stop', 'stop at the entry', 'trailing stop', 'open at the end'):
        sub = [t for t in blue if t['how'] == how]
        if sub:
            print(f"  {how:<20} {len(sub):>5}  avg {statistics.fmean(t['pct'] for t in sub):+.2f}%")


if __name__ == '__main__':
    main()
