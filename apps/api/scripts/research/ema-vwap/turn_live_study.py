"""The real TURN alerts under a plain bracket, on Yahoo's true 1m candles.

Question (the operator, 2026-11-30): "can we measure TURN alerts with 5% TP and 10% STP, with the same conditions
         and rules?" TURN (script v47, stage `turn`): a bounce off a basis that fell and turned up; its alert is the
         green close above the basis, which the script means as the entry.
Data     export-turns.sql → turns_live.csv (tier_events, stage 'turn'). The script sent TURNs on one day only,
         2026-11-25: none is stored for 11-27 or 11-30, so the setup is switched off in the operator's 1-minute
         alert since then. Candles: Yahoo's 1m, the cache pop_live_study.py uses.
Rules    Two entries: bought at the alert's price (the candle's close, as the setup means it), and the
         automation's waiting buy (a buy stop --off % above the alert, valid --valid candles). The exit: all the
         shares at the take-profit or at the stop, whichever comes first; a candle that holds both counts as the
         stop, except the candle that fills a buy stop (its high comes after the fill). The automation's ranges,
         its price floor and its list condition (a stock on the Momentum list must show RVol 1m 12,000%+; the
         pop's size has no meaning for a TURN); one trade per ticker a day. Before commission; a stop's result
         has --slip % of slippage in it.
Caution  One day. Yahoo's pre-market candles carry prints TradingView does not show.

Run:  python turn_live_study.py data/turns_live.csv --candles data/yahoo1m
"""
import argparse, bisect, collections, csv, datetime, json, os, statistics, sys, time, urllib.error, urllib.request, zoneinfo

sys.dont_write_bytecode = True
ap = argparse.ArgumentParser()
ap.add_argument('turns')
ap.add_argument('--candles', required=True)
ap.add_argument('--tp', type=float, default=5.0)
ap.add_argument('--sl', type=float, default=10.0)
ap.add_argument('--off', type=float, default=7.0)
ap.add_argument('--valid', type=int, default=5)
ap.add_argument('--gap', type=float, default=1.0)
ap.add_argument('--slip', type=float, default=1.0)
ap.add_argument('--minprice', type=float, default=0.5)
ap.add_argument('--fit', type=float, default=2.5)
ap.add_argument('--ranges', default='04:00-05:00,07:00-09:30,09:30-16:00')
ap.add_argument('--tz', default='Asia/Tashkent')
args = ap.parse_args()
ET = zoneinfo.ZoneInfo('America/New_York')
TZ = zoneinfo.ZoneInfo(args.tz)
hm = lambda s: int(s[:2]) * 60 + int(s[3:5])
RANGES = tuple((hm(a), hm(b)) for a, b in (part.split('-') for part in args.ranges.split(',')))
RV_MIN = 12000.0
os.makedirs(args.candles, exist_ok=True)


def yahoo_week(tk, mon):
    out = os.path.join(args.candles, f'{tk}_{mon:%Y%m%d}.json')
    if os.path.exists(out):
        return json.load(open(out))
    a = datetime.datetime.combine(mon, datetime.time(0), ET)
    b = a + datetime.timedelta(days=6)
    url = (f'https://query1.finance.yahoo.com/v8/finance/chart/{tk.replace(".", "-")}?interval=1m'
           f'&period1={int(a.timestamp())}&period2={int(b.timestamp())}&includePrePost=true')
    bars = None
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
            res = json.load(urllib.request.urlopen(req, timeout=20))['chart']['result'][0]
            q = res['indicators']['quote'][0]
            bars = [[t, o, h, l, c] for t, o, h, l, c in zip(res.get('timestamp') or [], q['open'], q['high'], q['low'], q['close'])
                    if None not in (o, h, l, c)]
            break
        except urllib.error.HTTPError as e:
            if e.code in (404, 422):
                bars = []
                break
        except Exception:
            pass
        time.sleep(2 * (attempt + 1))
    if bars is None:
        return []
    json.dump(bars, open(out, 'w'))
    time.sleep(0.3)
    return bars


num = lambda s: float(s) if s not in ('', None) else None
ALERTS = []
for r in csv.DictReader(open(args.turns)):
    at = datetime.datetime.fromtimestamp(int(r['ts']), ET)
    ALERTS.append(dict(ticker=r['ticker'], ts=int(r['ts']), day=at.date(), price=num(r['price']), fall=num(r['fall_pct']),
                       on_list=r['on_screen'] == 't', rv1=num(r['rv1']), grade=r['grade']))
DAYS = sorted({a['day'] for a in ALERTS})
WEEKS = {}


def place(a):
    mon = a['day'] - datetime.timedelta(days=a['day'].weekday())
    if (a['ticker'], mon) not in WEEKS:
        WEEKS[(a['ticker'], mon)] = yahoo_week(a['ticker'], mon)
    rows = []
    for ts, o, h, l, c in WEEKS[(a['ticker'], mon)]:
        et = datetime.datetime.fromtimestamp(ts, ET)
        if et.date() == a['day'] and 240 <= et.hour * 60 + et.minute <= 1199:
            rows.append((ts, o, h, l, c))
    if not rows or a['price'] is None:
        return False
    starts = [r[0] for r in rows]
    closed = a['ts'] // 60 * 60 - 60
    best = None
    for start in (closed, closed - 60, closed + 60):
        k = bisect.bisect_left(starts, start)
        if k < len(rows) and starts[k] == start:
            gap = abs(rows[k][4] / a['price'] - 1) * 100
            if gap <= args.fit and (best is None or gap < best[1] - 0.5):
                best = (k, gap)
    if best is None:
        return False
    a['rows'], a['i'] = rows, best[0]
    a['t'] = (lambda et: et.hour * 60 + et.minute)(datetime.datetime.fromtimestamp(rows[best[0]][0], ET))
    return True


def bracket(rows, j, E, tp, sl, inside):
    """All the shares at +tp % or at −sl %, from candle j → (%, how, the candle it ended in)."""
    target, stop = E * (1 + tp / 100), E * (1 - sl / 100)
    start = j + 1
    if inside:
        if rows[j][1] >= E * 0.99999:
            start = j                              # bought at the open: the whole candle is after the fill
        else:
            if rows[j][2] >= target:               # the fill candle's high comes after the fill
                return tp, 'take-profit', j
            if rows[j][4] <= stop:
                return (stop * (1 - args.slip / 100) / E - 1) * 100, 'stop', j
    for k in range(start, len(rows)):
        o, h, l, c = rows[k][1:5]
        if l <= stop:
            return (min(stop, o) * (1 - args.slip / 100) / E - 1) * 100, 'stop', k
        if h >= target:
            return (max(target, o) / E - 1) * 100, 'take-profit', k
    return (rows[-1][4] / E - 1) * 100, 'held to the end of the day', len(rows) - 1


def enter(a, how):
    """→ (candle, price, bought inside it) or None. 'at': the alert's price; 'stop': the waiting buy."""
    rows, i = a['rows'], a['i']
    if how == 'at':
        return i, rows[i][4], False
    level = a['price'] * (1 + args.off / 100)
    for k in range(i + 1, min(len(rows), i + args.valid + 1)):
        if rows[k][2] >= level:
            px = max(level, rows[k][1])
            return (k, px, True) if px <= level * (1 + args.gap / 100) else None
    return None


def trades(pool, how, tp, sl, want=lambda a: True):
    seen, out = set(), []
    for a in pool:
        key = (a['ticker'], a['day'])
        if key in seen or not want(a):
            continue
        e = enter(a, how)
        if e is None:
            continue
        seen.add(key)
        j, E, inside = e
        pct, end, k = bracket(a['rows'], j, E, tp, sl, inside)
        out.append(dict(a=a, j=j, E=E, pct=pct, how=end, exit_k=k))
    return out


def line(label, pool, how, tp, sl, want=lambda a: True):
    cand = [a for a in pool if want(a)]
    trs = trades(pool, how, tp, sl, want)
    if not trs:
        return f"    {label:<64}{len(cand):>6} {0:>6}"
    pct = [t['pct'] for t in trs]
    tps, sls = sum(t['how'] == 'take-profit' for t in trs), sum(t['how'] == 'stop' for t in trs)
    return (f"    {label:<64}{len(cand):>6} {len(trs):>6} {100 * tps / len(trs):>8.0f}% {100 * sls / len(trs):>7.0f}% {len(trs) - tps - sls:>5} "
            f"{statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% {sum(4 * x for x in pct):>+10.0f}$")


placed = [a for a in ALERTS if place(a)]
in_range = lambda a: any(lo <= a['t'] < hi for lo, hi in RANGES)
priced = lambda a: a['price'] >= args.minprice
listed_ok = lambda a: not a['on_list'] or a['rv1'] is None or a['rv1'] >= RV_MIN
POOL = [a for a in placed if priced(a)]
print(f"Real TURN alerts: {len(ALERTS)} on {len(DAYS)} day(s) ({DAYS[0]} → {DAYS[-1]}); found on Yahoo's candles: {len(placed)}; "
      f"priced ${args.minprice:g} and over: {len(POOL)}; on the Momentum list: {sum(a['on_list'] for a in POOL)}; inside the ranges: {sum(in_range(a) for a in POOL)}.")
hours = collections.Counter(("04:00–05:00" if 240 <= a['t'] < 300 else "05:00–07:00" if a['t'] < 420 else "07:00–09:30" if a['t'] < 570 else
                             "09:30–11:00" if a['t'] < 660 else "11:00–16:00" if a['t'] < 960 else "16:00–20:00") for a in POOL)
print("   by the hour (New York): " + ', '.join(f"{k} {hours[k]}" for k in sorted(hours)))
falls = [a['fall'] for a in POOL if a['fall'] is not None]
print(f"   the basis's fall before the turn: median {statistics.median(falls):.1f}%, {sum(f >= 10 for f in falls)} of {len(falls)} at 10% and over")

HEAD = f"    {'':<64}{'alerts':>6} {'trades':>6} {'TP first':>9} {'stopped':>8} {'open':>5} {'avg':>8} {'median':>7} {'sum on $400':>11}"
GROUPS = (("the automation's ranges and conditions", lambda a: in_range(a) and listed_ok(a)),
          ("…and on the Momentum list (where a TURN is announced)", lambda a: in_range(a) and listed_ok(a) and a['on_list']),
          ("every TURN inside the ranges", in_range),
          ("every TURN, all day", lambda a: True),
          ("inside the ranges, the basis fell 10% and over", lambda a: in_range(a) and a['fall'] is not None and a['fall'] >= 10),
          ("inside the ranges, the basis fell under 10%", lambda a: in_range(a) and a['fall'] is not None and a['fall'] < 10))
for how, title in (('at', "bought at the alert's price"), ('stop', f"the waiting buy +{args.off:g}% (valid {args.valid} candles)")):
    print(f"\n{title}, take-profit +{args.tp:g}% / stop −{args.sl:g}%, one trade per ticker a day")
    print(HEAD)
    for label, want in GROUPS:
        print(line(label, POOL, how, args.tp, args.sl, want))
print(f"\nOther brackets, the automation's ranges and conditions")
print(HEAD)
for how, title in (('at', "at the alert's price"), ('stop', f"waiting buy +{args.off:g}%")):
    for tp, sl in ((3, 10), (5, 10), (10, 10), (20, 10), (5, 5), (10, 5)):
        print(line(f"{title}: +{tp}% / −{sl}%{' (asked)' if (tp, sl) == (args.tp, args.sl) else ''}", POOL, how, tp, sl, lambda a: in_range(a) and listed_ok(a)))

# ---- trailing stops. "if trailing stop?" (the operator, after the brackets). Bought at the alert's price; the stop
# starts 10% under the buy and follows the highest price at a set distance; a candle's low is asked against the
# stop as the candles before it left it, then its high moves the stop. Beside them: the POP's exit as set (a quarter
# at +10%, the stop to the entry at +10%, then 20% under the highest price), and half at +5% with the rest trailing.
def trailing(rows, j, E, trail, sl=10.0, part=0.0, part_at=5.0, lock=None, trail_from=0.0):
    """→ (%, how, candle). `part` of the shares is sold at +`part_at` %; the stop goes to the entry at +`lock` %; the
    trail starts once the trade has gained `trail_from` %."""
    stop, hi, size, banked = E * (1 - sl / 100), E, 1.0, 0.0
    for k in range(j + 1, len(rows)):
        o, h, l, c = rows[k][1:5]
        if l <= stop:
            px = min(stop, o)
            how = 'stop' if stop < E * 0.9999 else ('stop at the entry' if stop <= E * 1.0001 else 'trailing stop')
            return banked + size * (px * (1 - args.slip / 100) / E - 1) * 100, how, k
        if part > 0 and size == 1.0 and h >= E * (1 + part_at / 100):
            banked, size = part * part_at, 1.0 - part
        hi = max(hi, h)
        gained = (hi / E - 1) * 100
        if lock is not None and gained >= lock:
            stop = max(stop, E)
        if gained >= trail_from:
            stop = max(stop, hi * (1 - trail / 100))
    return banked + size * (rows[-1][4] / E - 1) * 100, 'held to the end of the day', len(rows) - 1


def trail_line(label, want, **kw):
    seen, res = set(), []
    for a in POOL:
        key = (a['ticker'], a['day'])
        if key in seen or not want(a):
            continue
        seen.add(key)
        res.append(trailing(a['rows'], a['i'], a['rows'][a['i']][4], **kw))
    if not res:
        return f"    {label:<64}{0:>6}"
    pct = sorted((r[0] for r in res), reverse=True)
    wins, full = sum(x > 0 for x in pct), sum(r[1] == 'stop' for r in res)
    return (f"    {label:<64}{len(res):>6} {100 * wins / len(res):>8.0f}% {100 * full / len(res):>9.0f}% {sum(r[1].startswith('held') for r in res):>5} "
            f"{statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% {pct[0]:>+7.1f}% {sum(4 * x for x in pct):>+10.0f}$ {sum(4 * x for x in pct[2:]):>+10.0f}$")


as_set = lambda a: in_range(a) and listed_ok(a)
TRAILS = (("trailing 5% from the buy", dict(trail=5.0)), ("trailing 10% from the buy", dict(trail=10.0)), ("trailing 15% (stop −10% first)", dict(trail=15.0)),
          ("trailing 20% (stop −10% first)", dict(trail=20.0)),
          ("stop −10%, to the entry at +5%, then trailing 10%", dict(trail=10.0, lock=5.0, trail_from=5.0)),
          ("half at +5%, the rest: stop to the entry, then trailing 10%", dict(trail=10.0, part=0.5, part_at=5.0, lock=5.0, trail_from=5.0)),
          ("the POP's exit as set (a quarter at +10%, to the entry, trail 20%)", dict(trail=20.0, part=0.25, part_at=10.0, lock=10.0, trail_from=10.0)))
for gname, want in (("the automation's ranges and conditions", as_set), ("every TURN inside the ranges", in_range)):
    print(f"\nTrailing stops, bought at the alert's price, {gname}")
    print(f"    {'':<64}{'trades':>6} {'in profit':>9} {'full stop':>10} {'open':>5} {'avg':>8} {'median':>7} {'best':>8} {'sum on $400':>11} {'no best 2':>10}")
    fixed = [t['pct'] for t in trades(POOL, 'at', args.tp, args.sl, want)]
    fs = sorted(fixed, reverse=True)
    print(f"    {f'+{args.tp:g}% / −{args.sl:g}% (the bracket above)':<64}{len(fs):>6} {100 * sum(x > 0 for x in fs) / len(fs):>8.0f}% {'':>10} {'':>5} "
          f"{statistics.fmean(fs):>+7.2f}% {statistics.median(fs):>+6.1f}% {fs[0]:>+7.1f}% {sum(4 * x for x in fs):>+10.0f}$ {sum(4 * x for x in fs[2:]):>+10.0f}$")
    for label, kw in TRAILS:
        print(trail_line(label, want, **kw))

clock = lambda a, k: datetime.datetime.fromtimestamp(a['rows'][k][0], TZ).strftime('%H:%M')
print(f"\nThe trades bought at the alert's price, +{args.tp:g}% / −{args.sl:g}%, the automation's ranges and conditions; times in {args.tz}")
print(f"  {'date':<11}{'ticker':<7}{'TURN':>6} {'alert':>8} {'fall':>6} {'list':>5} | {'out':>6} {'how':<27} {'result':>7}")
for t in sorted(trades(POOL, 'at', args.tp, args.sl, lambda a: in_range(a) and listed_ok(a)), key=lambda t: t['a']['rows'][t['a']['i']][0])[:60]:
    a = t['a']
    day = datetime.datetime.fromtimestamp(a['rows'][a['i']][0], TZ)
    print(f"  {day:%Y-%m-%d} {a['ticker']:<7}{clock(a, a['i']):>6} {a['price']:>8.4g} {(a['fall'] or 0):>5.1f}% {'on' if a['on_list'] else 'off':>5} | "
          f"{clock(a, t['exit_k']):>6} {t['how']:<27} {t['pct']:>+6.1f}%")
