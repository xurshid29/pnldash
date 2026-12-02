"""The automation's rule on the REAL POP alerts and true candles (2026-11-29)

Every POP study before this one found its POPs with a replica of the script run on our own
candles (1m bars from ~20-second snapshots of Momentum rows, volume from Finviz's day total).
The operator looked two of them up on TradingView (SCAG 11-23, PDC 11-27): "in TV, these are not
yellow POPs". The replica puts POPs on other candles than the script does and colours them by
another volume. This script takes no POP from the replica: it reads the alerts TradingView sent
(export-pops.sql: tier_events, stage 'pop', with the script's own `weak`, `ran_pct`, `vol_x`,
RVol) and plays the rule on Yahoo's 1m candles.

POP      a real alert. Its candle is the 1m candle that had just closed when the server received
         it (the one before, or after, when that fits the alert's price better; an alert whose
         price fits no candle within --fit % is left out).
Rule     the automation's as set on 2026-11-29: a buy stop --off % above the alert's price good
         for --valid candles; half sold at +10%, a stop −10% that goes to the entry at +10%, the
         other half trailing 20%. Its conditions: the alert priced --minprice and over, `ran_pct`
         12 and over, and for a stock on the Momentum list the list's RVol 1m (the row's `rv1`)
         12,000% and over; a stock off the list has no such reading and passes. Its ranges:
         04:00–05:00 and 09:30–11:00 New York.
One a    one trade per ticker a day: the first alert that passes and fills.
ticker
Tables   1: the alerts. 2: the rule over all the yellow alerts, over those inside the ranges, and
         as the automation is set (ranges and conditions). 3: the buy stop at other offsets.
         4: every trade with its times (--tz), to look up on a chart. 5 (with --rows): the
         replica's POPs of the same days against the real ones.
Caution  the alerts exist since 2026-11-26 only: a day or two until more sessions are in.

Run:  python pop_live_study.py pops_live.csv --candles data/yahoo1m [--rows rows.csv.gz]
"""
import argparse, bisect, collections, csv, datetime, glob, json, os, statistics, sys, time, urllib.error, urllib.request, zoneinfo

sys.dont_write_bytecode = True
ap = argparse.ArgumentParser()
ap.add_argument('pops')
ap.add_argument('--candles', required=True, help="a folder for Yahoo's 1m candles (one file per ticker-week, fetched once)")
ap.add_argument('--rows', default='', help='the rows export: compares the replica\'s POPs of the same days with the real ones')
ap.add_argument('--off', type=float, default=5.0)
ap.add_argument('--half', type=float, default=10.0, help="the take-profit that sells half, %% above the entry")
ap.add_argument('--lock', type=float, default=10.0, help='the stop goes to the entry once the trade has gained this %%')
ap.add_argument('--trail', type=float, default=20.0, help="the exit as set: the rest trails this %% under the highest price once the take-profit's part has sold")
ap.add_argument('--portion', type=float, default=0.5, help='the part of the shares the take-profit sells')
ap.add_argument('--ranges', default='04:00-05:00,09:30-11:00', help='the hours it trades in, New York, "HH:MM-HH:MM,…"')
ap.add_argument('--valid', type=int, default=5)
ap.add_argument('--gap', type=float, default=1.0)
ap.add_argument('--slip', type=float, default=1.0)
ap.add_argument('--minprice', type=float, default=0.5)
ap.add_argument('--fit', type=float, default=2.5, help="an alert's price must be within this %% of its candle's close")
ap.add_argument('--bblen', type=int, default=30, help="the length of the band of table 4d's exit (the operator's: 30)")
ap.add_argument('--macd', default='12,26,9', help="the BACK's MACD: fast,slow,signal (the script's 12,26,9; the operator's 3,12,5)")
ap.add_argument('--backs', default='', help='the real BACK alerts (export-backs.sql): section 4h')
ap.add_argument('--show', type=int, default=9, help="the rule of table 4e whose trades are listed one by one")
ap.add_argument('--tz', default='Asia/Tashkent')
ap.add_argument('--tws', default='', help="the helper's candle folder (tools/tws-bridge/logs/candles): TWS's own 1m candles stand in for "
                "Yahoo's over the span each file covers (section 4m and every other table)")
args = ap.parse_args()
ET = zoneinfo.ZoneInfo('America/New_York')
TZ = zoneinfo.ZoneInfo(args.tz)
hm = lambda s: int(s[:2]) * 60 + int(s[3:5])
RANGES = tuple((hm(a), hm(b)) for a, b in (part.split('-') for part in args.ranges.split(',')))    # New York minutes of the day
RAN_MIN, RV_MIN = 12.0, 12000.0
os.makedirs(args.candles, exist_ok=True)


TWS_FILES = {}
TWS_VOL = {}        # (ticker, epoch) -> the candle's volume, from the helper's TWS files (Yahoo's pre-market has none)


def tws_candles(tk):
    """The helper's TWS candles of a ticker (`--tws`): {epoch: [t, o, h, l, c]} and the spans the files cover, [from, to)."""
    if tk not in TWS_FILES:
        rows, spans = {}, []
        for f in sorted(glob.glob(os.path.join(args.tws, '*', f'{tk}.json'))) if args.tws else []:
            d = json.load(open(f))
            if not d.get('candles') or d.get('span') is None:
                continue                                        # a file of the first build (from 04:00 of its day only) is left out
            for c in d['candles']:
                rows[int(c[0])] = [int(c[0]), c[1], c[2], c[3], c[4]]
                TWS_VOL[(tk, int(c[0]))] = c[5]
            to = datetime.datetime.fromisoformat(d['to'].replace('Z', '+00:00')).timestamp()
            spans.append((min(int(c[0]) for c in d['candles']), int(to)))
        TWS_FILES[tk] = (rows, spans)
    return TWS_FILES[tk]


def yahoo_week(tk, mon):
    """The week's 1m candles: Yahoo's, with TWS's own (`--tws`) in their place over the spans the helper saved."""
    bars = yahoo_week_only(tk, mon)
    rows, spans = tws_candles(tk)
    if not rows:
        return bars
    a = datetime.datetime.combine(mon, datetime.time(0), ET).timestamp()
    b = a + 7 * 86400
    inside = lambda t: any(lo <= t < hi for lo, hi in spans)
    out = [r for r in bars if not inside(r[0])] + [r for t, r in rows.items() if a <= t < b and inside(t)]
    return sorted(out, key=lambda r: r[0])


def yahoo_week_only(tk, mon):
    out = os.path.join(args.candles, f'{tk}_{mon:%Y%m%d}.json')
    # the running week is fetched again once its file is an hour old: a file saved on Monday has no Tuesday in it (ten
    # minutes, the first number, made every run of a session fetch the whole week again, a couple of minutes each)
    running = datetime.datetime.now(ET).date() < mon + datetime.timedelta(days=7)
    if os.path.exists(out) and not (running and time.time() - os.path.getmtime(out) > 3600):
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
for r in csv.DictReader(open(args.pops)):
    at = datetime.datetime.fromtimestamp(int(r['ts']), ET)
    ALERTS.append(dict(ticker=r['ticker'], ts=int(r['ts']), at=at, day=at.date(), weak=r['weak'] == 't', price=num(r['price']),
                       vol_x=num(r['vol_x']), ran=num(r['ran_pct']), tv_rv1=num(r['tv_rv1']), on_list=r['on_screen'] == 't', rv1=num(r['rv1']),
                       # the alert's own band width (v51) and POP candle body (v54), when the export has them (section 4m)
                       alert_bw=num(r.get('bb_w')), body=num(r.get('body_pct'))))
DAYS = sorted({a['day'] for a in ALERTS})
WEEKS = {}


def candles(tk, day):
    """The day's candles from 04:00 to 20:00 New York → (rows of (ts, o, h, l, c), their start times)."""
    mon = day - datetime.timedelta(days=day.weekday())
    if (tk, mon) not in WEEKS:
        WEEKS[(tk, mon)] = yahoo_week(tk, mon)
    rows = []
    for ts, o, h, l, c in WEEKS[(tk, mon)]:
        et = datetime.datetime.fromtimestamp(ts, ET)
        if et.date() == day and 240 <= et.hour * 60 + et.minute <= 1199:
            rows.append((ts, o, h, l, c))
    return rows, [r[0] for r in rows]


def place(a):
    """The alert on the candles: its POP candle's index, or None. The candle that closed as the alert arrived, else a neighbour."""
    rows, starts = candles(a['ticker'], a['day'])
    if not rows or a['price'] is None:
        return None
    closed = a['ts'] // 60 * 60 - 60
    best = None
    for start in (closed, closed - 60, closed + 60):
        k = bisect.bisect_left(starts, start)
        if k < len(rows) and starts[k] == start:
            gap = abs(rows[k][4] / a['price'] - 1) * 100
            if gap <= args.fit and (best is None or gap < best[1] - 0.5):
                best = (k, gap)
    if best is None:
        return None
    a['rows'], a['i'] = rows, best[0]
    a['t'] = (lambda et: et.hour * 60 + et.minute)(datetime.datetime.fromtimestamp(rows[best[0]][0], ET))
    a['bw'], a['over'] = band_at(a['ticker'], a['day'], rows[best[0]][0])
    return best[0]


# The Bollinger band at the alert (BB 20, 2 on the 1m closes, as the operator's chart draws it), from
# the week's candles so that it carries over the days as the chart's does. Two readings, the ones
# pop_band_study.py tables 18–19 found on the replica's POPs (2026-11-29) and docs/vwap-setup.md
# §22.12 keeps as a rule to apply: how wide the band stood three candles before the POP candle
# (upper line to lower, in % of its middle), and where the POP candle closed against the upper
# line (%; above 0 = over it). The cuts are the replica's and are not refitted here: narrow under
# NARROW, wide over WIDE.
NARROW, WIDE = 6.8, 9.6
BANDS = {}


def band_at(tk, day, start):
    mon = day - datetime.timedelta(days=day.weekday())
    if (tk, mon) not in BANDS:
        if (tk, mon) not in WEEKS:
            WEEKS[(tk, mon)] = yahoo_week(tk, mon)
        rows = [r for r in WEEKS[(tk, mon)]
                if 240 <= (lambda et: et.hour * 60 + et.minute)(datetime.datetime.fromtimestamp(r[0], ET)) <= 1199]
        closes = [r[4] for r in rows]
        up, mid = [None] * len(rows), [None] * len(rows)
        for i in range(19, len(rows)):
            w = closes[i - 19:i + 1]
            mid[i] = statistics.fmean(w)
            up[i] = mid[i] + 2 * statistics.pstdev(w)
        BANDS[(tk, mon)] = ({r[0]: i for i, r in enumerate(rows)}, up, mid, closes)
    index, up, mid, closes = BANDS[(tk, mon)]
    k = index.get(start)
    if k is None:
        return None, None
    width = 200 * (up[k - 3] - mid[k - 3]) / mid[k - 3] if k >= 3 and up[k - 3] is not None and mid[k - 3] else None
    over = (closes[k] / up[k] - 1) * 100 if up[k] else None
    return width, over


def enter_stop(a, off):
    rows, i = a['rows'], a['i']
    level = a['price'] * (1 + off / 100)
    for k in range(i + 1, min(len(rows), i + args.valid + 1)):
        ko, kh, kc = rows[k][1], rows[k][2], rows[k][4]
        if kh >= level:
            px = max(level, ko)
            return (k, px, kc) if px <= level * (1 + args.gap / 100) else None
    return None


def play(a, j, E, same, sl=10.0, half=10.0, lock=10.0, trail=None, inside=True, seen=None):
    """The exit as set (careful order) → dict(pct, how, half_k, exit_k, exit_px).

    The candle that fills the buy: the buy fills at the trigger while the candle is on its way up,
    so the candle's high comes at or after the fill and counts for the take-profit, the stop's
    move to the entry and the trail; its low may have come before, so only the close is asked
    against the stop as the high left it. A candle that opens at or above the trigger is bought
    at its open, and all of it is after the fill. (The operator found the gap on BBCI 11-27:
    bought at 2.856 in a candle that went on to 3.29.)
    """
    rows = a['rows']
    trail = args.trail if trail is None else trail                  # --trail (default 20, the operator's)
    stop = E * (1 - sl / 100)
    hi, size, banked, half_k = E, 1.0, 0.0, None
    kind = lambda: 'stop' if stop < E * 0.9999 else ('stop at the entry' if stop <= E * 1.0001 else 'trailing stop')

    def moved(h, k):
        nonlocal hi, size, banked, half_k, stop
        if size == 1.0 and h >= E * (1 + half / 100):
            banked, size, half_k = args.portion * half, 1.0 - args.portion, k
        hi = max(hi, h)
        gained = (hi / E - 1) * 100
        if gained >= lock:
            stop = max(stop, E)
        if gained >= half:
            stop = max(stop, hi * (1 - trail / 100))

    # `inside` = bought inside candle j by a buy stop, on the way up (what the text above says). Not inside: bought at
    # candle j's close, or (with `seen`) inside it on the way down, where only `seen`, its close, is known to come after.
    start = j + 1
    if inside and rows[j][1] >= E * 0.99999:
        start = j
    else:
        if inside:
            moved(rows[j][2], j)
        elif seen is not None:
            moved(seen, j)
        if same <= stop:
            return dict(pct=banked + size * (stop * (1 - args.slip / 100) / E - 1) * 100, how=kind(), half_k=half_k, exit_k=j, exit_px=stop)
    for k in range(start, len(rows)):
        o, h, l, c = rows[k][1:5]
        if l <= stop:
            level = min(stop, o)
            return dict(pct=banked + size * (level * (1 - args.slip / 100) / E - 1) * 100, how=kind(), half_k=half_k, exit_k=k, exit_px=level)
        moved(h, k)
    return dict(pct=banked + size * (rows[-1][4] / E - 1) * 100, how='held to the end of the day', half_k=half_k, exit_k=len(rows) - 1, exit_px=rows[-1][4])


in_range = lambda a: any(lo <= a['t'] < hi for lo, hi in RANGES)
priced = lambda a: a['price'] >= args.minprice
conditions = lambda a: a['ran'] is not None and a['ran'] >= RAN_MIN and (not a['on_list'] or a['rv1'] is None or a['rv1'] >= RV_MIN)


def trades(pool, off=None, want=lambda a: True):
    off = args.off if off is None else off
    seen, out = set(), []
    for a in pool:
        key = (a['ticker'], a['day'])
        if key in seen or not want(a):
            continue
        e = enter_stop(a, off)
        if e is None:
            continue
        seen.add(key)
        j, E, same = e
        out.append(dict(a=a, j=j, E=E, **play(a, j, E, same, half=args.half, lock=args.lock)))
    return out


def line(label, pool, off=None, want=lambda a: True):
    cand = [a for a in pool if want(a)]
    trs = trades(pool, off, want)
    if not trs:
        return f"  {label:<58}{len(cand):>6} {0:>6}"
    pct = sorted((t['pct'] for t in trs), reverse=True)
    return (f"  {label:<58}{len(cand):>6} {len(trs):>6} {100 * sum(x > 0 for x in pct) / len(pct):>5.0f}% {statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% "
            f"{(statistics.fmean(pct[1:]) if len(pct) > 1 else float('nan')):>+8.2f}% {100 * sum(t['how'] == 'stop' for t in trs) / len(trs):>7.0f}% "
            f"{100 * sum(t['half_k'] is not None for t in trs) / len(trs):>9.0f}%")


yellow_all = [a for a in ALERTS if not a['weak']]
placed = [a for a in yellow_all if place(a) is not None]
gray = [a for a in ALERTS if a['weak']]
print(f"Real POP alerts: {len(ALERTS)} on {len(DAYS)} day(s) ({DAYS[0]} → {DAYS[-1]}): {len(yellow_all)} yellow, {len(gray)} gray.")
print(f"1) The yellow ones: {sum(a['on_list'] for a in yellow_all)} on the Momentum list at the alert, {sum(not a['on_list'] for a in yellow_all)} off it; "
      f"{sum(1 for a in yellow_all if a['price'] is not None and a['price'] < args.minprice)} priced under ${args.minprice:g}; "
      f"{sum(1 for a in yellow_all if a['ran'] is not None and a['ran'] < RAN_MIN)} with a pop under {RAN_MIN:g}%; "
      f"{sum(1 for a in yellow_all if a['on_list'] and a['rv1'] is not None and a['rv1'] < RV_MIN)} on the list with RVol 1m under {RV_MIN:,.0f}%. "
      f"Found on Yahoo's candles: {len(placed)} of {len(yellow_all)}.")
hours = collections.Counter(("04:00–05:00" if 240 <= a['t'] < 300 else "05:00–07:00" if a['t'] < 420 else "07:00–09:30" if a['t'] < 570 else
                             "09:30–11:00" if a['t'] < 660 else "11:00–16:00" if a['t'] < 960 else "16:00–20:00") for a in placed)
print("   by the hour (New York): " + ', '.join(f"{k} {hours[k]}" for k in sorted(hours)))

print(f"\n2) The rule as set (buy stop +{args.off:g}%, half at +10%, stop −10% and to the entry at +10%, the rest trailing 20%), one trade per ticker a day")
HEAD = f"  {'':<58}{'alerts':>6} {'trades':>6} {'win':>6} {'avg':>8} {'median':>7} {'no best1':>9} {'stopped':>8} {'half sold':>10}"
print(HEAD)
POOL = [a for a in placed if priced(a)]
print(line("every yellow alert, all day", POOL))
print(line("…inside the two ranges", POOL, want=in_range))
print(line("…with the two conditions, all day", POOL, want=conditions))
print(line("as the automation is set (ranges and conditions)", POOL, want=lambda a: in_range(a) and conditions(a)))
print(line("on the Momentum list, all day", POOL, want=lambda a: a['on_list']))
print(line("off the list, all day", POOL, want=lambda a: not a['on_list']))

print(f"\n2b) The band at the alert (BB 20, 2 on 1m closes; narrow = under {NARROW}% wide three candles before the POP candle, wide = over {WIDE}%), "
      f"the rule as set, all day and inside the ranges")
print(HEAD)
narrow = lambda a: a['bw'] is not None and a['bw'] < NARROW
wide = lambda a: a['bw'] is not None and a['bw'] > WIDE
over_line = lambda a: a['over'] is not None and a['over'] > 0
for where, place_ in (("all day", lambda a: True), ("in the ranges", in_range)):
    print(line(f"{where}: narrow band before the pop", POOL, want=lambda a: place_(a) and narrow(a)))
    print(line(f"{where}: middle", POOL, want=lambda a: place_(a) and a['bw'] is not None and not narrow(a) and not wide(a)))
    print(line(f"{where}: wide band before the pop", POOL, want=lambda a: place_(a) and wide(a)))
    print(line(f"{where}: the POP candle closes over the upper line", POOL, want=lambda a: place_(a) and over_line(a)))
    print(line(f"{where}: …at or under it", POOL, want=lambda a: place_(a) and a['over'] is not None and not over_line(a)))
    print(line(f"{where}: the filter (not wide, and over the line)", POOL, want=lambda a: place_(a) and a['bw'] is not None and not wide(a) and over_line(a)))
    print(line(f"{where}: the filter and the two conditions", POOL, want=lambda a: place_(a) and conditions(a) and a['bw'] is not None and not wide(a) and over_line(a)))
print(f"   no band at the alert (fewer than 23 candles in the week before it): {sum(1 for a in POOL if a['bw'] is None)} of {len(POOL)} alerts")

print("\n3) The buy stop at other offsets (every yellow alert, all day)")
print(HEAD)
for off in (3, 5, 6, 7, 8, 10):
    print(line(f"buy stop +{off}%{' (now)' if off == 5 else ''}", POOL, off=off))

clock = lambda a, k: datetime.datetime.fromtimestamp(a['rows'][k][0], TZ).strftime('%H:%M')
print(f"\n4) Every trade of every yellow alert, all day, times in {args.tz} (the candle's minute). range = inside the automation's ranges; "
      f"cond = passes its conditions; a stop's result has {args.slip:g}% of slippage in it.")
print(f"  {'date':<11}{'ticker':<7}{'POP':>6} {'alert':>8} {'pop %':>6} {'list':>5} {'range':>6} {'cond':>5} {'band':>6} {'over':>6} | {'bought':>6} {'at':>8} | {'half +10%':>9} | {'out':>6} {'at':>8} {'how':<26} | {'result':>7}")
def show(trs):
    for t in sorted(trs, key=lambda t: t['a']['rows'][t['a']['i']][0]):
        a = t['a']
        day = datetime.datetime.fromtimestamp(a['rows'][a['i']][0], TZ)
        band = f"{a['bw']:>5.1f}%" if a['bw'] is not None else f"{'—':>6}"
        line_ = f"{a['over']:>+5.1f}%" if a['over'] is not None else f"{'—':>6}"
        print(f"  {day:%Y-%m-%d} {a['ticker']:<7}{clock(a, a['i']):>6} {a['price']:>8.4g} {a['ran']:>5.1f}% {'on' if a['on_list'] else 'off':>5} "
              f"{'yes' if in_range(a) else 'no':>6} {'yes' if conditions(a) else 'no':>5} {band} {line_} | {clock(a, t['j']):>6} {t['E']:>8.4g} | "
              f"{(clock(a, t['half_k']) if t['half_k'] is not None else '—'):>9} | {clock(a, t['exit_k']):>6} {t['exit_px']:>8.4g} {t['how']:<26} | {t['pct']:>+6.1f}%")


show(trades(POOL))
print("\n4b) …and the trades inside the automation's ranges only (the first yellow alert of a ticker inside a range that fills)")
show(trades(POOL, want=in_range))
# The yellow alerts inside the ranges that gave no trade: the buy stop was not reached, or the ticker had traded.
quiet = [a for a in POOL if in_range(a) and enter_stop(a, args.off) is None]
print(f"   yellow alerts inside the ranges whose buy stop was not reached: {len(quiet)}: "
      + ', '.join(f"{a['ticker']} {datetime.datetime.fromtimestamp(a['rows'][a['i']][0], TZ):%H:%M}" for a in quiet))

# ---- 4c: the BK after the real yellow POPs. "…to measure BKs which are after the yellow POP, with the same settings and
# conditions", then "can we make it work as a pullback, so fire bk when price touches the line, not when candle closes"
# (the operator, 2026-11-30). No touch alert exists yet, so both BKs are worked out here from the real POP's candle on
# Yahoo's candles, as pop_band_study.py --backs does for the replica's POPs:
#   the bounce (the script's BACK): within 20 candles of the POP and before a close under the basis (SMA 15 of the 1m
#     closes), a low within 1% above the basis, then a green close above it with the basis rising and the MACD (12 26 9)
#     above its signal; bought at that close
#   the touch: the first candle after the POP whose low reaches the line (the basis as the candle before left it, with
#     1% above it or without) while that wait is on; bought there, inside the candle, on the way down
# The exit is the one set above; a range is asked of the candle that gives the signal; one trade per ticker a day.
LINES = {}
MACD_STATE = {}
MACD_FAST, MACD_SLOW, MACD_SIG = (int(x) for x in args.macd.split(','))
minute_of = lambda ts: (lambda et: et.hour * 60 + et.minute)(datetime.datetime.fromtimestamp(ts, ET))


def ema(xs, n):
    out = [None] * len(xs)
    s = next((i for i, x in enumerate(xs) if x is not None), None)
    if s is None or len(xs) - s < n:
        return out
    e = sum(xs[s:s + n]) / n
    out[s + n - 1] = e
    for i in range(s + n, len(xs)):
        e += (xs[i] - e) * 2 / (n + 1)
        out[i] = e
    return out


def lines(tk, day):
    """ts → (the basis, the basis a candle before, MACD green) on the week's candles, which carry over the days as the chart's do."""
    mon = day - datetime.timedelta(days=day.weekday())
    if (tk, mon) not in LINES:
        rows = []
        for m in (mon - datetime.timedelta(days=7), mon):     # last week in front: a Monday's first minutes have their lines
            if (tk, m) not in WEEKS:
                WEEKS[(tk, m)] = yahoo_week(tk, m)
            rows += [r for r in WEEKS[(tk, m)] if 240 <= minute_of(r[0]) <= 1199]
        closes = [r[4] for r in rows]
        basis = [statistics.fmean(closes[k - 14:k + 1]) if k >= 14 else None for k in range(len(rows))]
        fast, slow = ema(closes, MACD_FAST), ema(closes, MACD_SLOW)
        macd = [f - s if f is not None and s is not None else None for f, s in zip(fast, slow)]
        sig = ema(macd, MACD_SIG)
        LINES[(tk, mon)] = {r[0]: (basis[k], basis[k - 1] if k else None, macd[k] is not None and sig[k] is not None and macd[k] > sig[k])
                            for k, r in enumerate(rows)}
        # the MACD's three averages at each candle's close: what a price inside the next candle is read against
        MACD_STATE[(tk, mon)] = {r[0]: (fast[k], slow[k], sig[k]) for k, r in enumerate(rows)}
    return LINES[(tk, mon)]


def macd_green_at(tk, day, prev_ts, price):
    """Whether the MACD would stand above its signal with `price` as the forming candle's close: the script's reading
    at that moment inside a candle. `prev_ts` is the candle before. None when the averages are not there yet."""
    mon = day - datetime.timedelta(days=day.weekday())
    lines(tk, day)
    f, sl_, sg = MACD_STATE[(tk, mon)].get(prev_ts, (None, None, None))
    if f is None or sl_ is None or sg is None:
        return None
    f2 = f + (price - f) * 2 / (MACD_FAST + 1)
    s2 = sl_ + (price - sl_) * 2 / (MACD_SLOW + 1)
    m2 = f2 - s2
    return m2 > sg + (m2 - sg) * 2 / (MACD_SIG + 1)


def find_bk(a):
    if 'bk' in a:
        return a['bk']
    rows, i, L = a['rows'], a['i'], lines(a['ticker'], a['day'])
    out, touched = dict(bounce=None, touch=None, line=None, line_green_prev=None, line_green_live=None), False
    for k in range(i + 1, min(len(rows), i + 21)):
        b, pb, green_ = L[rows[k][0]]
        if b is None or pb is None:
            break
        o, h, l, c = rows[k][1:5]
        if out['touch'] is None and l <= pb * 1.01:
            out['touch'] = (k, min(o, pb * 1.01))
        if out['line'] is None and l <= pb:
            out['line'] = (k, min(o, pb))
            # the MACD at the touch, two ways: as the candle before closed, and with the line's price as this candle's
            out['line_green_prev'] = L[rows[k - 1][0]][2]
            out['line_green_live'] = macd_green_at(a['ticker'], a['day'], rows[k - 1][0], min(o, pb))
        if c < b:
            break
        if l <= b * 1.01:
            touched = True
        if out['bounce'] is None and touched and c > o and c > b and b > pb and green_:
            out['bounce'] = k
    a['bk'] = out
    return out


def bk_trade(a, kind, how='at'):
    """One real POP → its BK trade (or None). kind: 'bounce' | 'touch' | 'line'; how: 'at' (bought at the signal's price),
    'stop' (the waiting buy --off % above it), 'line_out' (a touch: what is left goes at the first close under the basis)."""
    f = find_bk(a)
    if f[kind] is None:
        return None
    rows = a['rows']
    ex = dict(half=args.half, lock=args.lock)
    if kind == 'bounce':
        k = f['bounce']
        E = rows[k][4]
        if how == 'stop':
            e = enter_stop(dict(a, i=k, price=E), args.off)
            return None if e is None else dict(a=a, k=k, j=e[0], E=e[1], **play(a, e[0], e[1], e[2], **ex))
        return dict(a=a, k=k, j=k, E=E, **play(a, k, E, E, inside=False, **ex))
    k, E = f[kind]
    if how == 'stop':
        level = E * (1 + args.off / 100)
        if rows[k][4] >= level:                        # the candle of the touch closed above the trigger: filled in it
            return dict(a=a, k=k, j=k, E=level, **play(a, k, level, rows[k][4], inside=False, seen=rows[k][4], **ex))
        e = enter_stop(dict(a, i=k, price=E), args.off)
        return None if e is None else dict(a=a, k=k, j=e[0], E=e[1], **play(a, e[0], e[1], e[2], **ex))
    if rows[k][3] <= E * 0.9:                          # the low came at or after the fill: stopped in the same candle
        return dict(a=a, k=k, j=k, E=E, pct=(0.9 * (1 - args.slip / 100) - 1) * 100, how='stop', half_k=None, exit_k=k, exit_px=E * 0.9)
    b = a
    if how == 'line_out':
        L = lines(a['ticker'], a['day'])
        end = next((m for m in range(k, len(rows)) if L[rows[m][0]][0] is not None and rows[m][4] < L[rows[m][0]][0]), len(rows) - 1)
        b = dict(a, rows=rows[:end + 1])
    t = play(b, k, E, rows[k][4], inside=False, seen=rows[k][4], **ex)
    if how == 'line_out' and t['how'].startswith('held') and t['exit_k'] < len(rows) - 1:
        t['how'] = 'close under the line'
    return dict(a=a, k=k, j=k, E=E, **t)


def bk_trades(pool, kind, how='at', want=lambda a: True, skip=frozenset()):
    seen, out = set(), []
    for a in pool:
        key = (a['ticker'], a['day'])
        if key in seen or key in skip or not want(a):
            continue
        t = bk_trade(a, kind, how)
        if t is None or t['E'] < args.minprice or not any(lo <= minute_of(a['rows'][t['k']][0]) < hi for lo, hi in RANGES):
            continue
        seen.add(key)
        out.append(t)
    return out


def bk_line(label, trs):
    if not trs:
        return f"  {label:<70}{0:>6}"
    pct = sorted((t['pct'] for t in trs), reverse=True)
    return (f"  {label:<70}{len(trs):>6} {100 * sum(x > 0 for x in pct) / len(pct):>5.0f}% {statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% "
            f"{(statistics.fmean(pct[1:]) if len(pct) > 1 else float('nan')):>+8.2f}% {100 * sum(t['how'] == 'stop' for t in trs) / len(trs):>7.0f}%")


found = [find_bk(a) for a in POOL]
print(f"\n4c) The BK after the real yellow POPs ({len(POOL)} on Yahoo's candles): {sum(f['touch'] is not None for f in found)} come back to within 1% of the line, "
      f"{sum(f['line'] is not None for f in found)} to the line itself, {sum(f['bounce'] is not None for f in found)} give the bounce's close. "
      f"The exit as set, inside the ranges (asked of the signal's candle), one trade per ticker a day, before commission.")
band_ok = lambda a: a['bw'] is not None and a['bw'] <= WIDE
for cname, cond in (("the conditions and the band limit (as set now)", lambda a: conditions(a) and band_ok(a)), ("the conditions, no band limit", conditions),
                    ("every yellow alert", lambda a: True)):
    print(f"  {cname}\n  {'':<70}{'trades':>6} {'win':>6} {'avg':>8} {'median':>7} {'no best1':>9} {'stopped':>8}")
    pop_trs = trades(POOL, want=lambda a: in_range(a) and cond(a))
    print(bk_line(f"  the POP: buy stop +{args.off:g}% (what it does now)", pop_trs))
    print(bk_line("  the BK at the bounce's close (as it fires now): bought at its price", bk_trades(POOL, 'bounce', want=cond)))
    print(bk_line(f"  …the same BK with the buy stop +{args.off:g}% above it", bk_trades(POOL, 'bounce', 'stop', want=cond)))
    print(bk_line("  the BK at the touch, 1% above the line (asked): bought there", bk_trades(POOL, 'touch', want=cond)))
    print(bk_line("  …at the touch of the line itself: bought there", bk_trades(POOL, 'line', want=cond)))
    print(bk_line("  …the touch (1% above), out at the first close under the line", bk_trades(POOL, 'touch', 'line_out', want=cond)))
    print(bk_line(f"  …the touch (1% above) with the buy stop +{args.off:g}% above it", bk_trades(POOL, 'touch', 'stop', want=cond)))
    done = frozenset((t['a']['ticker'], t['a']['day']) for t in pop_trs)
    print(bk_line("  the touch on the tickers the POP buy did not trade (added to it)", bk_trades(POOL, 'touch', want=cond, skip=done)))
print(f"\n  The touch trades (1% above the line, bought there), the conditions, no band limit; times in {args.tz}")
print(f"  {'date':<11}{'ticker':<7}{'POP':>6} {'alert':>8} {'band':>6} | {'touch':>6} {'at':>8} | {'quarter':>7} | {'out':>6} {'at':>8} {'how':<26} | {'result':>7}")
for t in sorted(bk_trades(POOL, 'touch', want=conditions), key=lambda t: t['a']['rows'][t['k']][0]):
    a = t['a']
    day = datetime.datetime.fromtimestamp(a['rows'][a['i']][0], TZ)
    print(f"  {day:%Y-%m-%d} {a['ticker']:<7}{clock(a, a['i']):>6} {a['price']:>8.4g} {(f'{a['bw']:.1f}%' if a['bw'] is not None else '—'):>6} | {clock(a, t['k']):>6} {t['E']:>8.4g} | "
          f"{(clock(a, t['half_k']) if t['half_k'] is not None else '—'):>7} | {clock(a, t['exit_k']):>6} {t['exit_px']:>8.4g} {t['how']:<26} | {t['pct']:>+6.1f}%")

# ---- 4d: the exit by the band. "let's measure one more exit rule - BB bands with Length 30 (this is important), and
# when candle's both open and close below its upper row we exit (and also -10% stp), and, with the stocks which pass
# our settings and conditions" (the operator, 2026-11-30, the day MNDR's stop at the entry was touched by a cent
# before a run to +31%). The band: BB(--bblen, 2) on the 1m closes, as the chart draws it; last week's candles are
# put before this week's so that a Monday has its band from the first minute. The rule, for all the shares:
#   out at the close of the first candle whose open and close are both under the upper line of that candle
#   or at the stop 10% under the buy, whichever comes first
# The candle that fills the buy is asked too, at its close (it opened under the trigger; a pop that closes back
# under the line in the same minute is the first such candle). Beside it, on the same buys: the exit as set, the
# same band rule with length 20, and the band rule for what is left after the quarter is sold at +10%.
UPPERS = {}


def upper_line(tk, day, n):
    """ts → the upper line of BB(n, 2) at that candle, from last week's and this week's candles."""
    mon = day - datetime.timedelta(days=day.weekday())
    if (tk, mon, n) not in UPPERS:
        rows = []
        for m in (mon - datetime.timedelta(days=7), mon):
            if (tk, m) not in WEEKS:
                WEEKS[(tk, m)] = yahoo_week(tk, m)
            rows += [r for r in WEEKS[(tk, m)] if 240 <= minute_of(r[0]) <= 1199]
        closes = [r[4] for r in rows]
        up = {}
        for i in range(n - 1, len(rows)):
            w = closes[i - n + 1:i + 1]
            up[rows[i][0]] = statistics.fmean(w) + 2 * statistics.pstdev(w)
        UPPERS[(tk, mon, n)] = up
    return UPPERS[(tk, mon, n)]


def play_band(a, j, E, same, n, sl=10.0, quarter=False, lock=None, keep=0.0, trail=20.0):
    """The band's exit → dict(pct, how, half_k, exit_k, exit_px). `quarter`: the take-profit as set sells its part at
    +--half % first (the fill candle's high counts for it, as in `play`), and the band decides for the rest.
    `lock`: the stop goes to the entry once the trade has gained that much (as set: 10). `keep`: the part of what is
    held that stays after the band's signal has sold the rest; it then trails `trail` % under the highest price."""
    rows, up = a['rows'], upper_line(a['ticker'], a['day'], n)
    stop = E * (1 - sl / 100)
    size, banked, half_k = 1.0, 0.0, None
    hi, trailing = E, False

    def under(k):
        u = up.get(rows[k][0])
        return u is not None and rows[k][1] < u and rows[k][4] < u

    def took(h, k):
        nonlocal size, banked, half_k, hi, stop
        if quarter and half_k is None and h >= E * (1 + args.half / 100):
            banked, size, half_k = banked + size * args.portion * args.half, size * (1.0 - args.portion), k
        hi = max(hi, h)
        if lock is not None and (hi / E - 1) * 100 >= lock:
            stop = max(stop, E)
        if trailing:
            stop = max(stop, hi * (1 - trail / 100))

    def signal(c, k):
        """The band says out at this close → the result when everything goes, None when a part stays to trail."""
        nonlocal size, banked, trailing, stop
        if keep <= 0 or trailing:
            return None if trailing else done(c, 'band', k, 0.0)
        banked, size, trailing = banked + size * (1 - keep) * (c / E - 1) * 100, size * keep, True
        stop = max(stop, hi * (1 - trail / 100))
        return None

    kind = lambda: 'stop' if stop < E * 0.9999 else ('stop at the entry' if stop <= E * 1.0001 else 'trailing stop')
    done = lambda px, how, k, slip: dict(pct=banked + size * (px * (1 - slip / 100) / E - 1) * 100, how=how, half_k=half_k, exit_k=k, exit_px=px)
    start = j + 1
    if rows[j][1] >= E * 0.99999:
        start = j                                  # bought at the open: the whole candle is after the fill
    else:
        took(rows[j][2], j)
        if same <= stop:
            return done(stop, kind(), j, args.slip)
        if under(j):
            out = signal(same, j)
            if out is not None:
                return out
    for k in range(start, len(rows)):
        o, h, l, c = rows[k][1:5]
        if l <= stop:
            return done(min(stop, o), kind(), k, args.slip)
        took(h, k)
        if under(k):
            out = signal(c, k)
            if out is not None:
                return out
    return done(rows[-1][4], 'held to the end of the day', len(rows) - 1, 0.0)


def exit_trades(pool, want, how):
    """The buys of `trades` (the buy stop as set, one a ticker a day), each closed by `how(a, j, E, same)`."""
    seen, out = set(), []
    for a in pool:
        key = (a['ticker'], a['day'])
        if key in seen or not want(a):
            continue
        e = enter_stop(a, args.off)
        if e is None:
            continue
        seen.add(key)
        j, E, same = e
        out.append(dict(a=a, k=a['i'], j=j, E=E, **how(a, j, E, same)))
    return out


EXITS = (("as set (a quarter at +10%, stop to the entry, trail 20%)", lambda a, j, E, same: play(a, j, E, same, half=args.half, lock=args.lock)),
         (f"the band, length {args.bblen} (asked): out when a candle opens and closes under the upper line; stop −10%", lambda a, j, E, same: play_band(a, j, E, same, args.bblen)),
         ("…the same with length 20", lambda a, j, E, same: play_band(a, j, E, same, 20)),
         (f"…a quarter at +10% as set, the rest by the band (length {args.bblen})", lambda a, j, E, same: play_band(a, j, E, same, args.bblen, quarter=True)),
         (f"…the band (length {args.bblen}) with the stop to the entry at +10%", lambda a, j, E, same: play_band(a, j, E, same, args.bblen, lock=args.lock)),
         (f"…the band (length {args.bblen}) sells half, the other half trails 20%; stop to the entry at +10%", lambda a, j, E, same: play_band(a, j, E, same, args.bblen, lock=args.lock, keep=0.5)))
print(f"\n4d) The exit by the band (BB {args.bblen}, 2 on the 1m closes), on the same buys (buy stop +{args.off:g}%, one a ticker a day), before commission")
for cname, cond in (("the conditions, inside the ranges (as set now)", lambda a: in_range(a) and conditions(a)),
                    ("every yellow alert inside the ranges", in_range), ("every yellow alert, all day", lambda a: True)):
    print(f"  {cname}\n  {'':<100}{'trades':>6} {'win':>6} {'avg':>8} {'median':>7} {'no best1':>9} {'stopped':>8} {'sum on $400':>12}")
    for label, how in EXITS:
        trs = exit_trades(POOL, cond, how)
        if not trs:
            print(f"    {label:<98}{0:>6}")
            continue
        pct = sorted((t['pct'] for t in trs), reverse=True)
        print(f"    {label:<98}{len(trs):>6} {100 * sum(x > 0 for x in pct) / len(pct):>5.0f}% {statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% "
              f"{(statistics.fmean(pct[1:]) if len(pct) > 1 else float('nan')):>+8.2f}% {100 * sum(t['how'] == 'stop' for t in trs) / len(trs):>7.0f}% {sum(4 * x for x in pct):>+11.0f}$")
print(f"\n  The trades under the band's exit (length {args.bblen}) beside the exit as set, every yellow alert inside the ranges; times in {args.tz}")
print(f"  {'date':<11}{'ticker':<7}{'POP':>6} {'alert':>8} {'cond':>5} | {'bought':>6} {'at':>8} | {'band: out':>9} {'at':>8} {'how':<27} {'result':>7} | {'as set: out':>11} {'how':<26} {'result':>7}")
band_trs = exit_trades(POOL, in_range, EXITS[1][1])
set_trs = {(t['a']['ticker'], t['a']['day']): t for t in exit_trades(POOL, in_range, EXITS[0][1])}
for t in sorted(band_trs, key=lambda t: t['a']['rows'][t['a']['i']][0]):
    a = t['a']
    s = set_trs[(a['ticker'], a['day'])]
    day = datetime.datetime.fromtimestamp(a['rows'][a['i']][0], TZ)
    print(f"  {day:%Y-%m-%d} {a['ticker']:<7}{clock(a, a['i']):>6} {a['price']:>8.4g} {'yes' if conditions(a) else 'no':>5} | {clock(a, t['j']):>6} {t['E']:>8.4g} | "
          f"{clock(a, t['exit_k']):>9} {t['exit_px']:>8.4g} {t['how']:<27} {t['pct']:>+6.1f}% | {clock(a, s['exit_k']):>11} {s['how']:<26} {s['pct']:>+6.1f}%")

# ---- 4e: the exits put together. The operator, 2026-11-30, with PARA's chart (the band's upper line in red, the POP's
# basis in orange): "my preferred exits would be - both open and close under red line or close under orange line, or
# our current exit rule. I'd like to combine all of them and construct the best exit rule and measure with it".
# Three kinds of piece, and every rule below is some of them:
#   the stops as set     the stop 10% under the buy; its move to the entry once the trade has gained 10%; the 20% trail
#                        under the highest price once it has gained 10%
#   the take-profit      a quarter of the shares at +10%
#   the band (red)       a candle that opens and closes under the upper line of BB(--bblen, 2): it sells all that is
#                        held, or half of it, once
#   the basis (orange)   a close under the POP's basis (the SMA of 15 one-minute closes): it sells all that is held.
#                        It is the script's own end of a run
# A signal is acted on at its candle's close. The candle that fills the buy counts as in `play`: its high for the
# take-profit and the stops' moves, its close for the stop and the two signals.
BASES = {}


def basis_line(tk, day, n=15):
    """ts → the SMA of the last n closes at that candle, from last week's and this week's candles."""
    mon = day - datetime.timedelta(days=day.weekday())
    if (tk, mon, n) not in BASES:
        rows = []
        for m in (mon - datetime.timedelta(days=7), mon):
            if (tk, m) not in WEEKS:
                WEEKS[(tk, m)] = yahoo_week(tk, m)
            rows += [r for r in WEEKS[(tk, m)] if 240 <= minute_of(r[0]) <= 1199]
        closes = [r[4] for r in rows]
        BASES[(tk, mon, n)] = {rows[i][0]: statistics.fmean(closes[i - n + 1:i + 1]) for i in range(n - 1, len(rows))}
    return BASES[(tk, mon, n)]


def play_mix(a, j, E, same, quarter=False, lock=None, trail=None, band=0.0, basis=False, sl=10.0, room=0.0):
    """One buy under a mix of the pieces → dict(pct, how, half_k, exit_k, exit_px). `band`: the part of what is held
    that the band's signal sells (0 = the band is not asked, 1 = all); `basis`: a close under the basis sells all;
    `room`: the stop's move at +`lock` % goes this % under the entry, not to the entry itself."""
    rows = a['rows']
    up = upper_line(a['ticker'], a['day'], args.bblen) if band > 0 else {}
    base = basis_line(a['ticker'], a['day']) if basis else {}
    st = dict(stop=E * (1 - sl / 100), size=1.0, banked=0.0, hi=E, half_k=None, band_done=False)

    def moved(h, k):
        if quarter and st['half_k'] is None and h >= E * (1 + args.half / 100):
            st['banked'] += st['size'] * args.portion * args.half
            st['size'] *= 1.0 - args.portion
            st['half_k'] = k
        st['hi'] = max(st['hi'], h)
        gained = (st['hi'] / E - 1) * 100
        if lock is not None and gained >= lock:
            st['stop'] = max(st['stop'], E * (1 - room / 100))
        if trail is not None and gained >= args.half:
            st['stop'] = max(st['stop'], st['hi'] * (1 - trail / 100))

    def done(px, how, k, slip):
        return dict(pct=st['banked'] + st['size'] * (px * (1 - slip / 100) / E - 1) * 100, how=how, half_k=st['half_k'], exit_k=k, exit_px=px)

    def stopped(px, k):
        how = 'stop' if st['stop'] < E * (1 - room / 100) * 0.9999 else ('stop at the entry' if st['stop'] <= E * 1.0001 else 'trailing stop')
        return done(px, how, k, args.slip)

    def at_close(k):
        o, c = rows[k][1], rows[k][4]
        b = base.get(rows[k][0])
        if basis and b is not None and c < b:
            return done(c, 'close under the basis', k, 0.0)
        u = up.get(rows[k][0])
        if band > 0 and not st['band_done'] and u is not None and o < u and c < u:
            if band >= 1:
                return done(c, 'band', k, 0.0)
            st['banked'] += st['size'] * band * (c / E - 1) * 100
            st['size'] *= 1.0 - band
            st['band_done'] = True
        return None

    start = j + 1
    if rows[j][1] >= E * 0.99999:
        start = j                                  # bought at the open: the whole candle is after the fill
    else:
        moved(rows[j][2], j)
        if same <= st['stop']:
            return stopped(st['stop'], j)
        out = at_close(j)
        if out is not None:
            return out
    for k in range(start, len(rows)):
        o, h, l, c = rows[k][1:5]
        if l <= st['stop']:
            return stopped(min(st['stop'], o), k)
        moved(h, k)
        out = at_close(k)
        if out is not None:
            return out
    return done(rows[-1][4], 'held to the end of the day', len(rows) - 1, 0.0)


MIXES = ((f"1  as set: a quarter at +10%, stop to the entry, trail {args.trail:g}%", dict(quarter=True, lock=args.lock, trail=args.trail)),
         ("2  the band alone (all out), stop −10%", dict(band=1.0)),
         ("3  the basis alone (all out at a close under it), stop −10%", dict(basis=True)),
         ("4  the basis, with the stop to the entry at +10%", dict(basis=True, lock=args.lock)),
         ("5  the band or the basis, whichever comes first (all out), stop −10%", dict(band=1.0, basis=True)),
         ("6  the band sells half, the basis the rest; stop −10%", dict(band=0.5, basis=True)),
         ("7  the band sells half, the basis the rest; stop to the entry at +10%", dict(band=0.5, basis=True, lock=args.lock)),
         ("8  a quarter at +10%, stop to the entry, the rest at the basis (no trail)", dict(quarter=True, lock=args.lock, basis=True)),
         ("9  a quarter at +10%, stop to the entry, the rest at the basis or the 20% trail", dict(quarter=True, lock=args.lock, basis=True, trail=20.0)),
         ("10 a quarter at +10%, stop to the entry, the band sells half of the rest, the basis the rest", dict(quarter=True, lock=args.lock, band=0.5, basis=True)),
         ("11 the band sells half, the rest trails 20%; stop to the entry at +10%", dict(band=0.5, lock=args.lock, trail=20.0)),
         ("12 the basis or the 20% trail, stop to the entry at +10% (no take-profit)", dict(basis=True, lock=args.lock, trail=20.0)),
         ("13 the basis, stop −10%, no move to the entry, with a quarter at +10%", dict(quarter=True, basis=True)),
         ("14 as set, but the stop moves to 3% under the entry, not to the entry", dict(quarter=True, lock=args.lock, trail=20.0, room=3.0)),
         ("15 as set, but the stop moves to 5% under the entry", dict(quarter=True, lock=args.lock, trail=20.0, room=5.0)),
         ("16 as set with no move to the entry at all (stop −10%, then the trail)", dict(quarter=True, trail=20.0)))
# The engine against `play`: the exit as set must come out the same from both.
for t in trades(POOL):
    again = play_mix(t['a'], t['j'], t['E'], t['a']['rows'][t['j']][4], **MIXES[0][1])
    assert abs(again['pct'] - t['pct']) < 1e-9 and again['exit_k'] == t['exit_k'], (t['a']['ticker'], again, t['pct'])
print(f"\n4e) The exits put together (the band: BB {args.bblen}, 2, red; the basis: SMA 15, orange), on the same buys (buy stop +{args.off:g}%, one a ticker a day), "
      f"before commission. 'no best 2' = the average without the two best trades.")
for cname, cond in (("the conditions, inside the ranges (as set now)", lambda a: in_range(a) and conditions(a)), ("every yellow alert inside the ranges", in_range)):
    n = len(exit_trades(POOL, cond, lambda a, j, E, same: play_mix(a, j, E, same, **MIXES[0][1])))
    print(f"  {cname}: {n} trades\n  {'':<92}{'win':>5} {'avg':>8} {'median':>7} {'no best 2':>10} {'worst':>7} {'full stops':>10} {'sum on $400':>12} {'…no best 2':>11}")
    for label, mix in MIXES:
        trs = exit_trades(POOL, cond, lambda a, j, E, same, mix=mix: play_mix(a, j, E, same, **mix))
        if not trs:
            continue
        pct = sorted((t['pct'] for t in trs), reverse=True)
        rest = pct[2:]
        print(f"    {label:<90}{100 * sum(x > 0 for x in pct) / len(pct):>4.0f}% {statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% "
              f"{(statistics.fmean(rest) if rest else float('nan')):>+9.2f}% {pct[-1]:>+6.1f}% {100 * sum(t['how'] == 'stop' for t in trs) / len(trs):>9.0f}% "
              f"{sum(4 * x for x in pct):>+11.0f}$ {sum(4 * x for x in rest):>+10.0f}$")
pick = next((m for m in MIXES if m[0].startswith(str(getattr(args, 'show', 9)) + ' ')), MIXES[8])
print(f"\n  Trade by trade, every yellow alert inside the ranges; times in {args.tz}. Rule {pick[0].strip()} beside the exit as set")
print(f"  {'date':<11}{'ticker':<7}{'POP':>6} {'alert':>8} {'cond':>5} | {'bought':>6} {'at':>8} | {'out':>6} {'at':>8} {'how':<27} {'result':>7} | {'as set: out':>11} {'how':<26} {'result':>7}")
mix_trs = exit_trades(POOL, in_range, lambda a, j, E, same: play_mix(a, j, E, same, **pick[1]))
set_trs = {(t['a']['ticker'], t['a']['day']): t for t in exit_trades(POOL, in_range, lambda a, j, E, same: play_mix(a, j, E, same, **MIXES[0][1]))}
for t in sorted(mix_trs, key=lambda t: t['a']['rows'][t['a']['i']][0]):
    a = t['a']
    s = set_trs[(a['ticker'], a['day'])]
    day = datetime.datetime.fromtimestamp(a['rows'][a['i']][0], TZ)
    print(f"  {day:%Y-%m-%d} {a['ticker']:<7}{clock(a, a['i']):>6} {a['price']:>8.4g} {'yes' if conditions(a) else 'no':>5} | {clock(a, t['j']):>6} {t['E']:>8.4g} | "
          f"{clock(a, t['exit_k']):>6} {t['exit_px']:>8.4g} {t['how']:<27} {t['pct']:>+6.1f}% | {clock(a, s['exit_k']):>11} {s['how']:<26} {s['pct']:>+6.1f}%")

# ---- 4f: the plain bracket. "if our POPs with +5% / −10% ?" (the operator, 2026-12-01, after the TURN alerts of one
# afternoon came out ahead under that bracket, bought at the alert's price). All the shares at the take-profit or at
# the stop, whichever comes first; a candle that holds both counts as the stop, except the candle that fills a buy
# stop (its high comes after the fill). Two entries: the waiting buy as set, and bought at the alert's price (the
# POP candle's close), which is how the TURN was read.
def play_plain(a, j, E, tp, sl, inside):
    rows = a['rows']
    target, stop = E * (1 + tp / 100), E * (1 - sl / 100)
    start = j + 1
    if inside:
        if rows[j][1] >= E * 0.99999:
            start = j
        else:
            if rows[j][2] >= target:
                return dict(pct=tp, how='take-profit', half_k=None, exit_k=j, exit_px=target)
            if rows[j][4] <= stop:
                return dict(pct=(stop * (1 - args.slip / 100) / E - 1) * 100, how='stop', half_k=None, exit_k=j, exit_px=stop)
    for k in range(start, len(rows)):
        o, h, l, c = rows[k][1:5]
        if l <= stop:
            px = min(stop, o)
            return dict(pct=(px * (1 - args.slip / 100) / E - 1) * 100, how='stop', half_k=None, exit_k=k, exit_px=px)
        if h >= target:
            px = max(target, o)
            return dict(pct=(px / E - 1) * 100, how='take-profit', half_k=None, exit_k=k, exit_px=px)
    return dict(pct=(rows[-1][4] / E - 1) * 100, how='held to the end of the day', half_k=None, exit_k=len(rows) - 1, exit_px=rows[-1][4])


def plain_trades(pool, want, entry, tp=None, sl=10.0):
    """entry 'stop' = the waiting buy as set, 'at' = the alert's price; tp None = the exit as set."""
    seen, out = set(), []
    for a in pool:
        key = (a['ticker'], a['day'])
        if key in seen or not want(a):
            continue
        if entry == 'stop':
            e = enter_stop(a, args.off)
            if e is None:
                continue
            j, E, same = e
            inside = True
        else:
            j, E, same, inside = a['i'], a['rows'][a['i']][4], a['rows'][a['i']][4], False
        seen.add(key)
        if tp is None:
            res = play(a, j, E, same, half=args.half, lock=args.lock) if inside else play(a, j, E, same, half=args.half, lock=args.lock, inside=False)
        else:
            res = play_plain(a, j, E, tp, sl, inside)
        out.append(dict(a=a, j=j, E=E, **res))
    return out


print(f"\n4f) The plain bracket on the POPs, before commission ('TP first' = ended at the take-profit; 'no best 2' = the sum without the two best trades)")
for cname, cond in (("the conditions, inside the ranges (as set now)", lambda a: in_range(a) and conditions(a)), ("every yellow alert inside the ranges", in_range)):
    print(f"  {cname}\n  {'':<66}{'trades':>6} {'in profit':>9} {'TP first':>9} {'stopped':>8} {'avg':>8} {'median':>7} {'sum on $400':>12} {'no best 2':>10}")
    for label, entry, tp, sl in ((f"the waiting buy +{args.off:g}%, the exit as set", 'stop', None, 10.0),
                                 (f"the waiting buy +{args.off:g}%, +5% / −10% (asked)", 'stop', 5.0, 10.0),
                                 (f"the waiting buy +{args.off:g}%, +3% / −10%", 'stop', 3.0, 10.0),
                                 (f"the waiting buy +{args.off:g}%, +10% / −10%", 'stop', 10.0, 10.0),
                                 (f"the waiting buy +{args.off:g}%, +20% / −10%", 'stop', 20.0, 10.0),
                                 (f"the waiting buy +{args.off:g}%, +5% / −5%", 'stop', 5.0, 5.0),
                                 ("bought at the alert's price, +5% / −10%", 'at', 5.0, 10.0),
                                 ("bought at the alert's price, +10% / −10%", 'at', 10.0, 10.0),
                                 ("bought at the alert's price, the exit as set", 'at', None, 10.0)):
        trs = plain_trades(POOL, cond, entry, tp, sl)
        if not trs:
            print(f"    {label:<64}{0:>6}")
            continue
        pct = sorted((t['pct'] for t in trs), reverse=True)
        print(f"    {label:<64}{len(trs):>6} {100 * sum(x > 0 for x in pct) / len(pct):>8.0f}% {100 * sum(t['how'] == 'take-profit' for t in trs) / len(trs):>8.0f}% "
              f"{100 * sum(t['how'] == 'stop' for t in trs) / len(trs):>7.0f}% {statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% "
              f"{sum(4 * x for x in pct):>+11.0f}$ {sum(4 * x for x in pct[2:]):>+9.0f}$")

# ---- 4g: in at the alert, out under the basis. "and, the last one, enter at the alert price (without waiting), exit
# when both open and close under the POP basis (that orange line), without STP, and with out conditions and
# settings" (the operator, 2026-12-01; read as "with our conditions and settings", and shown without them too).
# Bought at the POP candle's close; everything goes at the close of the first later candle whose open and close are
# both under the basis (the SMA of 15 one-minute closes) of that candle; no stop at all.
def play_basis_body(a, j, E, inside, sl=None, body=True):
    """→ dict(pct, how, half_k, exit_k, exit_px). `body`: the candle's open must be under the basis too (False: its
    close alone); `sl`: a stop that far under the buy, None = none; `inside`: bought by a buy stop inside candle j."""
    rows, base = a['rows'], basis_line(a['ticker'], a['day'])
    stop = None if sl is None else E * (1 - sl / 100)

    def under(k):
        b = base.get(rows[k][0])
        return b is not None and rows[k][4] < b and (not body or rows[k][1] < b)

    out = lambda px, how, k, slip: dict(pct=(px * (1 - slip / 100) / E - 1) * 100, how=how, half_k=None, exit_k=k, exit_px=px)
    start = j + 1
    if inside:
        if rows[j][1] >= E * 0.99999:
            start = j
        else:
            if stop is not None and rows[j][4] <= stop:
                return out(stop, 'stop', j, args.slip)
            if under(j):
                return out(rows[j][4], 'under the basis', j, 0.0)
    for k in range(start, len(rows)):
        o, h, l, c = rows[k][1:5]
        if stop is not None and l <= stop:
            return out(min(stop, o), 'stop', k, args.slip)
        if under(k):
            return out(c, 'under the basis', k, 0.0)
    return out(rows[-1][4], 'held to the end of the day', len(rows) - 1, 0.0)


def basis_trades(pool, want, entry, **kw):
    seen, res = set(), []
    for a in pool:
        key = (a['ticker'], a['day'])
        if key in seen or not want(a):
            continue
        if entry == 'stop':
            e = enter_stop(a, args.off)
            if e is None:
                continue
            j, E, inside = e[0], e[1], True
        else:
            j, E, inside = a['i'], a['rows'][a['i']][4], False
        seen.add(key)
        res.append(dict(a=a, j=j, E=E, **play_basis_body(a, j, E, inside, **kw)))
    return res


print(f"\n4g) In at the alert's price, out when a candle opens and closes under the basis (SMA 15), no stop; before commission")
ROWS_G = (("at the alert's price, open and close under the basis, no stop (asked)", lambda want: basis_trades(POOL, want, 'at')),
          ("…the same with a stop 10% under the buy", lambda want: basis_trades(POOL, want, 'at', sl=10.0)),
          ("…the close alone under the basis, no stop", lambda want: basis_trades(POOL, want, 'at', body=False)),
          (f"the waiting buy +{args.off:g}%, open and close under the basis, no stop", lambda want: basis_trades(POOL, want, 'stop')),
          ("at the alert's price, the exit as set", lambda want: plain_trades(POOL, want, 'at')),
          (f"the waiting buy +{args.off:g}%, the exit as set (what it does now)", lambda want: plain_trades(POOL, want, 'stop')))
for cname, cond in (("the conditions, inside the ranges (as set now)", lambda a: in_range(a) and conditions(a)),
                    ("every yellow alert inside the ranges, no conditions", in_range), ("every yellow alert, all day, no conditions", lambda a: True)):
    print(f"  {cname}\n  {'':<74}{'trades':>6} {'in profit':>9} {'avg':>8} {'median':>7} {'worst':>8} {'best':>8} {'sum on $400':>12} {'no best 2':>10}")
    for label, make in ROWS_G:
        trs = make(cond)
        if not trs:
            print(f"    {label:<72}{0:>6}")
            continue
        pct = sorted((t['pct'] for t in trs), reverse=True)
        print(f"    {label:<72}{len(trs):>6} {100 * sum(x > 0 for x in pct) / len(pct):>8.0f}% {statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% "
              f"{pct[-1]:>+7.1f}% {pct[0]:>+7.1f}% {sum(4 * x for x in pct):>+11.0f}$ {sum(4 * x for x in pct[2:]):>+9.0f}$")
print(f"\n  The trades of the asked rule, the conditions inside the ranges; times in {args.tz}")
print(f"  {'date':<11}{'ticker':<7}{'POP':>6} {'bought at':>10} | {'out':>6} {'at':>8} {'how':<27} {'result':>8}")
for t in sorted(basis_trades(POOL, lambda a: in_range(a) and conditions(a), 'at'), key=lambda t: t['a']['rows'][t['a']['i']][0]):
    a = t['a']
    day = datetime.datetime.fromtimestamp(a['rows'][a['i']][0], TZ)
    print(f"  {day:%Y-%m-%d} {a['ticker']:<7}{clock(a, a['i']):>6} {t['E']:>10.4g} | {clock(a, t['exit_k']):>6} {t['exit_px']:>8.4g} {t['how']:<27} {t['pct']:>+7.1f}%")

# ---- 4h: the BACK as the pullback entry. "check BACK alerts once again, treat them as a pullback, only after the
# YELLOW POP (with bb width filter applied) and after the POP alert within the 10 candles only, so BK must be within
# the 10 candles after the YELLOW POP, with -5% STP and the same TP as our current rule" (the operator, 2026-12-01).
# Bought at the BACK's price (its candle's close); the stop 5% under the buy; the rest as set (a quarter at +10%, the
# stop to the entry at +10%, then 20% under the highest price). A range is asked of the BACK's candle. Two sources:
#   the real BACK alerts (--backs, export-backs.sql): `weak` says its POP was gray, `since_n` how many candles after
#     its POP it came, `bb_w` its POP's band (since script v51; before that the width is worked out here at the
#     candle `since_n` before the BACK)
#   the BACK worked out from each POP of the alerts file on the candles (find_bk's bounce), for the days that have no
#     real BACK alert
BAND_MAX = 9.6


def back_result(a, k, sl):
    E = a['rows'][k][4]
    return dict(a=a, k=k, j=k, E=E, **play(a, k, E, E, sl=sl, half=args.half, lock=args.lock, inside=False))


def back_table(title, rows_):
    print(f"  {title}\n  {'':<86}{'BACKs':>6} {'trades':>6} {'in profit':>9} {'stopped':>8} {'avg':>8} {'median':>7} {'worst':>7} {'sum on $400':>12} {'no best 2':>10}")
    for label, cand, trs in rows_:
        if not trs:
            print(f"    {label:<84}{cand:>6} {0:>6}")
            continue
        pct = sorted((t['pct'] for t in trs), reverse=True)
        print(f"    {label:<84}{cand:>6} {len(trs):>6} {100 * sum(x > 0 for x in pct) / len(pct):>8.0f}% {100 * sum(t['how'] == 'stop' for t in trs) / len(trs):>7.0f}% "
              f"{statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% {pct[-1]:>+6.1f}% {sum(4 * x for x in pct):>+11.0f}$ {sum(4 * x for x in pct[2:]):>+9.0f}$")


def one_a_day(items, key=lambda x: x):
    seen, out = set(), []
    for it in items:
        a = key(it)
        k_ = (a['ticker'], a['day'])
        if k_ not in seen:
            seen.add(k_)
            out.append(it)
    return out


print(f"\n4h) The BACK as the pullback entry: bought at the BACK's price, stop −5%, the take-profit side as set; before commission")
if args.backs:
    BACKS = []
    for r in csv.DictReader(open(args.backs)):
        at = datetime.datetime.fromtimestamp(int(r['ts']), ET)
        BACKS.append(dict(ticker=r['ticker'], ts=int(r['ts']), at=at, day=at.date(), weak=r['weak'] == 't', price=num(r['price']), since=int(r['since_n']) if r['since_n'] else None,
                          pop_bw=num(r['bb_w']), ran=num(r['ran_pct']), on_list=r['on_screen'] == 't', rv1=num(r['rv1'])))
    real = [b for b in BACKS if place(b) is not None and b['price'] >= args.minprice]
    for b in real:
        if b['pop_bw'] is None and b['since'] is not None and b['i'] - b['since'] >= 0:
            b['pop_bw'] = band_at(b['ticker'], b['day'], b['rows'][b['i'] - b['since']][0])[0]
    b_days = sorted({b['day'] for b in BACKS})
    print(f"  Real BACK alerts: {len(BACKS)} on {len(b_days)} day(s) ({b_days[0]} → {b_days[-1]}); after a yellow POP {sum(not b['weak'] for b in BACKS)}, a gray one {sum(b['weak'] for b in BACKS)}; "
          f"found on Yahoo's candles and priced ${args.minprice:g}+: {len(real)}.")
    yellow = lambda b: not b['weak']
    within = lambda n: (lambda b: b['since'] is not None and b['since'] <= n)
    narrow_pop = lambda b: b['pop_bw'] is not None and b['pop_bw'] <= BAND_MAX
    def real_row(label, want, sl=5.0):
        cand = [b for b in real if in_range(b) and want(b)]
        return (label, len(cand), [back_result(b, b['i'], sl) for b in one_a_day(cand)])
    asked = lambda b: yellow(b) and within(10)(b) and narrow_pop(b)
    back_table("the real BACK alerts, inside the ranges", (
        real_row("as asked: after a yellow POP out of a band ≤ 9.6%, within 10 candles; stop −5%", asked),
        real_row("…the same with the stop at −10%", asked, sl=10.0),
        real_row("…as asked, and the two conditions (the run 12%+, the list's RVol)", lambda b: asked(b) and conditions(b)),
        real_row("after a yellow POP within 10 candles, no band filter; stop −5%", lambda b: yellow(b) and within(10)(b)),
        real_row("after a yellow POP out of a narrow band, 11 to 20 candles after it; stop −5%", lambda b: yellow(b) and narrow_pop(b) and not within(10)(b)),
        real_row("every BACK after a yellow POP; stop −5%", yellow),
        real_row("after a gray POP, within 10 candles; stop −5%", lambda b: b['weak'] and within(10)(b)),
    ))
    print(f"\n  The real BACKs as asked, one by one; times in {args.tz}")
    print(f"  {'date':<11}{'ticker':<7}{'BACK':>6} {'bought':>8} {'after':>6} {'band':>6} | {'quarter':>7} | {'out':>6} {'at':>8} {'how':<27} {'result':>7}")
    for t in sorted(real_row('', asked)[2], key=lambda t: t['a']['rows'][t['a']['i']][0]):
        b = t['a']
        day = datetime.datetime.fromtimestamp(b['rows'][b['i']][0], TZ)
        print(f"  {day:%Y-%m-%d} {b['ticker']:<7}{clock(b, b['i']):>6} {t['E']:>8.4g} {b['since']:>5}c {b['pop_bw']:>5.1f}% | {(clock(b, t['half_k']) if t['half_k'] is not None else '—'):>7} | "
              f"{clock(b, t['exit_k']):>6} {t['exit_px']:>8.4g} {t['how']:<27} {t['pct']:>+6.1f}%")


def worked(label, want, max_gap=10, sl=5.0, lo_gap=1, pool=None, bracket=None):
    """The BACK worked out from the POPs of the alerts file (find_bk's bounce), bought at its close. `bracket`:
    (take-profit %, stop %) for a plain bracket in place of the stops as set."""
    cand = []
    for a in (POOL if pool is None else pool):
        k = find_bk(a)['bounce']
        if k is None or not lo_gap <= k - a['i'] <= max_gap or not want(a):
            continue
        if not any(lo <= minute_of(a['rows'][k][0]) < hi for lo, hi in RANGES) or a['rows'][k][4] < args.minprice:
            continue
        cand.append((a, k))
    if bracket is not None:
        return (label, len(cand), [dict(a=a, k=k, j=k, E=a['rows'][k][4], **play_plain(a, k, a['rows'][k][4], bracket[0], bracket[1], False))
                                   for a, k in one_a_day(cand, key=lambda it: it[0])])
    return (label, len(cand), [back_result(a, k, sl) for a, k in one_a_day(cand, key=lambda it: it[0])])


narrow_a = lambda a: a['bw'] is not None and a['bw'] <= BAND_MAX
back_table(f"\n  the BACK worked out from the {len(POOL)} yellow POPs of the alerts file ({DAYS[0]} → {DAYS[-1]}), inside the ranges", (
    worked("as asked: a POP out of a band ≤ 9.6%, the BACK within 10 candles; stop −5%", narrow_a),
    worked("…the same with the stop at −10%", narrow_a, sl=10.0),
    worked("…as asked, and the two conditions on the POP", lambda a: narrow_a(a) and conditions(a)),
    worked("the BACK within 10 candles, no band filter; stop −5%", lambda a: True),
    worked("a POP out of a narrow band, the BACK 11 to 20 candles after it; stop −5%", narrow_a, max_gap=20, lo_gap=11),
    worked("every BACK (within 20 candles), no band filter; stop −5%", lambda a: True, max_gap=20),
))
ref = trades(POOL, want=lambda a: in_range(a) and conditions(a))
rp = sorted((t['pct'] for t in ref), reverse=True)
print(f"    for comparison, the POPs' own trades as it does now (the waiting buy, the conditions): {len(ref)} trades, {100 * sum(x > 0 for x in rp) / max(1, len(rp)):.0f}% in profit, "
      f"sum {sum(4 * x for x in rp):+.0f}$, without the two best {sum(4 * x for x in rp[2:]):+.0f}$")

# ---- 4i: the pullback bought at the line. The operator, 2026-12-01, with POM's chart (the BK candle of 11-27 17:05
# dips to the basis near 4.0 and closes at 4.5): "you should not buy at the candle close, but as a pullback we need to
# try to enter at row touch/bounce". So the same rule with the buy at the touch: after a yellow POP out of a band no
# wider than 9.6%, the first candle within 10 candles whose low reaches the basis (as the candle before left it, so
# the level stands still while the candle forms), bought there by a waiting limit; the stop 5% under the buy, the
# take-profit side as set. In the candle of the buy the low came at or after the fill and is asked against the stop;
# its high may have come before, so only its close counts as traded after the fill. There is no real alert for this
# (the script's BACK fires at the bounce's close), so it is worked out from the POP alerts on the candles.
def touch_result(a, k, E, sl):
    rows = a['rows']
    if rows[k][3] <= E * (1 - sl / 100):
        px = E * (1 - sl / 100)
        return dict(a=a, k=k, j=k, E=E, pct=(px * (1 - args.slip / 100) / E - 1) * 100, how='stop', half_k=None, exit_k=k, exit_px=px)
    return dict(a=a, k=k, j=k, E=E, **play(a, k, E, rows[k][4], sl=sl, half=args.half, lock=args.lock, inside=False, seen=rows[k][4]))


def touched(label, pool, want, kind='line', max_gap=10, sl=5.0, skip=frozenset(), below=False):
    """`below`: only a touch whose price is under its POP alert's price."""
    cand = []
    for a in pool:
        hit = find_bk(a)[kind]
        if hit is None or hit[0] - a['i'] > max_gap or not want(a) or (a['ticker'], a['day']) in skip:
            continue
        k, E = hit
        if below and not E < a['price']:
            continue
        if not any(lo <= minute_of(a['rows'][k][0]) < hi for lo, hi in RANGES) or E < args.minprice:
            continue
        cand.append((a, k, E))
    return (label, len(cand), [touch_result(a, k, E, sl) for a, k, E in one_a_day(cand, key=lambda it: it[0])])


def touch_plain(a, k, E, tp, sl):
    """The touch's buy under a plain bracket: all the shares at +tp % or at −sl %. In the candle of the buy the low
    is asked against the stop first; a close at or over the target means the target was crossed after the fill."""
    rows = a['rows']
    target, stop = E * (1 + tp / 100), E * (1 - sl / 100)
    res = lambda pct, how, kk, px: dict(a=a, k=k, j=k, E=E, pct=pct, how=how, half_k=None, exit_k=kk, exit_px=px)
    if rows[k][3] <= stop:
        return res((stop * (1 - args.slip / 100) / E - 1) * 100, 'stop', k, stop)
    if rows[k][4] >= target:
        return res(tp, 'take-profit', k, target)
    for m in range(k + 1, len(rows)):
        o, h, l, c = rows[m][1:5]
        if l <= stop:
            px = min(stop, o)
            return res((px * (1 - args.slip / 100) / E - 1) * 100, 'stop', m, px)
        if h >= target:
            px = max(target, o)
            return res((px / E - 1) * 100, 'take-profit', m, px)
    return res((rows[-1][4] / E - 1) * 100, 'held to the end of the day', len(rows) - 1, rows[-1][4])


def touched_plain(label, pool, want, tp, sl, max_gap=10, skip=frozenset(), below=False, kind='line'):
    cand = []
    for a in pool:
        hit = find_bk(a)[kind]
        if hit is None or hit[0] - a['i'] > max_gap or not want(a) or (a['ticker'], a['day']) in skip:
            continue
        k, E = hit
        if below and not E < a['price']:
            continue
        if not any(lo <= minute_of(a['rows'][k][0]) < hi for lo, hi in RANGES) or E < args.minprice:
            continue
        cand.append((a, k, E))
    return (label, len(cand), [touch_plain(a, k, E, tp, sl) for a, k, E in one_a_day(cand, key=lambda it: it[0])])


REAL_DAYS = {datetime.date(2026, 11, 27), datetime.date(2026, 11, 30)}
print(f"\n4i) The pullback bought at the line (the touch of the basis after a yellow POP), stop −5%, the take-profit side as set; before commission")
for gname, pool in (("the real POP alerts of 11-27 and 11-30", [a for a in POOL if a['day'] in REAL_DAYS]), (f"every POP of the alerts file ({DAYS[0]} → {DAYS[-1]})", POOL)):
    if not pool:
        continue
    back_table(f"{gname}, inside the ranges", (
        touched("as asked: a POP out of a band ≤ 9.6%, the touch of the line within 10 candles; stop −5%", pool, narrow_a),
        touched("…bought 1% above the line (the script's own reach)", pool, narrow_a, kind='touch'),
        touched("…the line, the stop at −10%", pool, narrow_a, sl=10.0),
        touched("…the line, and the two conditions on the POP", pool, lambda a: narrow_a(a) and conditions(a)),
        touched("the touch of the line within 10 candles, no band filter; stop −5%", pool, lambda a: True),
        touched("a narrow band, the touch within 20 candles; stop −5%", pool, narrow_a, max_gap=20),
        touched("as asked, only on the tickers the POP's own waiting buy did not trade that day (added to it)", pool, narrow_a,
                skip=frozenset((t['a']['ticker'], t['a']['day']) for t in trades(pool, want=lambda a: in_range(a) and conditions(a)))),
        worked("for comparison, the BACK bought at its close (4h), a narrow band, within 10 candles; stop −5%", narrow_a) if pool is POOL else
        ("for comparison, see 4h for the BACK bought at its close", 0, []),
    ))
    own = sorted((t['pct'] for t in trades(pool, want=lambda a: in_range(a) and conditions(a))), reverse=True)
    print(f"    for comparison, the POPs' own trades as it does now (the waiting buy +{args.off:g}%, the conditions, the exit as set): {len(own)} trades, "
          f"{100 * sum(x > 0 for x in own) / max(1, len(own)):.0f}% in profit, sum {sum(4 * x for x in own):+.0f}$, without the two best {sum(4 * x for x in own[2:]):+.0f}$")
# "ok, if +10% / -10%, not trailing?" (the operator, the same day): the same buy at the line under plain brackets.
print(f"\n  The same buy at the line (a narrow band, within 10 candles) under plain brackets; 'in profit' counts the trades that ended above the buy")
for gname, pool in (("the real POP alerts of 11-27 and 11-30", [a for a in POOL if a['day'] in REAL_DAYS]), (f"every POP of the alerts file", POOL)):
    if not pool:
        continue
    rows_ = [touched("the stops and take-profit as set, stop −5% (the row above)", pool, narrow_a)]
    for tp, sl in ((10, 10), (10, 5), (5, 10), (5, 5), (15, 10), (20, 10)):
        rows_.append(touched_plain(f"+{tp}% / −{sl}%{' (asked)' if (tp, sl) == (10, 10) else ''}", pool, narrow_a, tp, sl))
    own_done = frozenset((t['a']['ticker'], t['a']['day']) for t in trades(pool, want=lambda a: in_range(a) and conditions(a)))
    rows_.append(touched_plain("+10% / −10%, only on the tickers the POP's own buy did not trade", pool, narrow_a, 10, 10, skip=own_done))
    back_table(f"{gname}, inside the ranges", rows_)
    for label, _, trs in rows_[1:2]:
        print(f"    (+10% / −10%: {sum(t['how'] == 'take-profit' for t in trs)} take-profits, {sum(t['how'] == 'stop' for t in trs)} stops, "
              f"{sum(t['how'].startswith('held') for t in trs)} open at the day's end)")
print(f"\n  The real POPs' pullbacks bought at the line, as asked, one by one; times in {args.tz}")
print(f"  {'date':<11}{'ticker':<7}{'POP':>6} {'alert':>8} {'band':>6} | {'touch':>6} {'bought':>8} {'stop':>8} | {'quarter':>7} | {'out':>6} {'at':>8} {'how':<27} {'result':>7}")
for t in sorted(touched('', [a for a in POOL if a['day'] in REAL_DAYS], narrow_a)[2], key=lambda t: t['a']['rows'][t['k']][0]):
    a = t['a']
    day = datetime.datetime.fromtimestamp(a['rows'][a['i']][0], TZ)
    print(f"  {day:%Y-%m-%d} {a['ticker']:<7}{clock(a, a['i']):>6} {a['price']:>8.4g} {a['bw']:>5.1f}% | {clock(a, t['k']):>6} {t['E']:>8.4g} {t['E'] * 0.95:>8.4g} | "
          f"{(clock(a, t['half_k']) if t['half_k'] is not None else '—'):>7} | {clock(a, t['exit_k']):>6} {t['exit_px']:>8.4g} {t['how']:<27} {t['pct']:>+6.1f}%")

# ---- 4j: the MACD as a condition. The operator, 2026-12-01, with their BACK settings on the chart (the MACD must be
# green, fast 3, slow 12, signal 5): "can you apply this MACD settings to you BK study and run again our latest
# measurement? In TV, such filter is removing too many low-quality BKs". Run with --macd 3,12,5 (the script's own
# lengths are 12,26,9). Two places the MACD can be asked:
#   the BACK at the bounce's close, as the script asks it: its candle closes with the MACD above its signal
#   the buy at the line: there is no close at the touch, so the MACD is read as the candle before closed, or at the
#     touch itself with the line's price standing in for the forming candle's close (what the script would read then)
print(f"\n4j) The MACD ({MACD_FAST} {MACD_SLOW} {MACD_SIG}) as a condition on the pullback after a yellow POP out of a narrow band, within 10 candles; before commission")
for gname, pool in (("the real POP alerts of 11-27 and 11-30", [a for a in POOL if a['day'] in REAL_DAYS]), ("every POP of the alerts file", POOL)):
    if not pool:
        continue
    mg = lambda key, val: (lambda a, key=key, val=val: narrow_a(a) and find_bk(a)[key] is val)
    back_table(f"{gname}, inside the ranges", (
        touched_plain("the buy at the line, no MACD asked; +10% / −10%", pool, narrow_a, 10, 10),
        touched_plain("…the MACD green as the candle before the touch closed", pool, mg('line_green_prev', True), 10, 10),
        touched_plain("…not green then", pool, mg('line_green_prev', False), 10, 10),
        touched_plain("…the MACD green at the touch itself", pool, mg('line_green_live', True), 10, 10),
        touched_plain("…not green at the touch", pool, mg('line_green_live', False), 10, 10),
        touched("the buy at the line, no MACD asked; the stops as set, stop −5%", pool, narrow_a),
        touched("…the MACD green as the candle before the touch closed", pool, mg('line_green_prev', True)),
        touched("…the MACD green at the touch itself", pool, mg('line_green_live', True)),
        worked("the BACK at the bounce's close (the MACD green at that close), bought there; +10% / −10%", narrow_a, pool=pool, bracket=(10, 10)),
        worked("…the same BACK, the stops as set, stop −5%", narrow_a, pool=pool),
    ))

# ---- 4k: the BK the operator wants automated. "I want to add our BKs to our automation … it must be within 10 candles
# only after the yellow POPs; it must be below its POP alert; exit rule can be the same as POP" (2026-12-01). The
# buy at the touch (the line itself, and 1% above it, which is where v53's alert fires with the BACK's tolerance at
# its default), within 10 candles of a yellow POP, only when that price is under the POP alert's price; the exit as
# the POP's (a quarter at +10%, stop −10% and to the entry at +10%, the rest trailing 20%). No other condition is
# theirs here; the rows after show what each of the POP's own conditions and the band's limit would add or take.
print(f"\n4k) The BK as the operator wants it automated: the touch within 10 candles of a yellow POP, priced under the POP's alert, the POP's exit (stop −10%); before commission")
for gname, pool in (("the real POP alerts of 11-27 and 11-30", [a for a in POOL if a['day'] in REAL_DAYS]), ("every POP of the alerts file", POOL)):
    if not pool:
        continue
    anyp = lambda a: True
    own_done = frozenset((t['a']['ticker'], t['a']['day']) for t in trades(pool, want=lambda a: in_range(a) and conditions(a)))
    back_table(f"{gname}, inside the ranges", (
        touched("as asked, bought at the line", pool, anyp, sl=10.0, below=True),
        touched("as asked, bought 1% above the line (where the alert fires by default)", pool, anyp, kind='touch', sl=10.0, below=True),
        touched("…the line, without 'under the POP's alert' (every touch within 10 candles)", pool, anyp, sl=10.0),
        touched("…the line, only the touches at or over the POP's alert", pool, lambda a: (find_bk(a)['line'] or (0, 0))[1] >= a['price'], sl=10.0),
        touched("as asked, and the POP's band no wider than 9.6%", pool, narrow_a, sl=10.0, below=True),
        touched("as asked, and the POP's two conditions (pop 12%+, the list's RVol)", pool, conditions, sl=10.0, below=True),
        touched("as asked, only on tickers the POP's own buy did not trade that day", pool, anyp, sl=10.0, below=True, skip=own_done),
        touched_plain("as asked, under a plain +10% / −10% bracket in place of the POP's exit", pool, anyp, 10, 10, below=True),
        touched_plain("…1% above the line, +10% / −10%", pool, anyp, 10, 10, below=True, kind='touch'),
    ))

# ---- 4l: the green POP. The operator, 2026-12-01, building the BK into the automation: "one rule, maybe can be applied
# only to BKs, that POP should be green candle only". The rule as their helper now runs it (the touch of the line within
# 10 candles, under the POP's alert, the POP's band no wider than 9.6%), split by the POP candle's colour on these
# candles (its close against its open; script v54 sends it as `body`). A doji is not green.
def pop_green(a):
    row = a['rows'][a['i']]
    return row[4] > row[1]

print(f"\n4l) The green POP: the BK as the helper runs it (the line within 10 candles, under the POP's alert, the POP's band ≤ 9.6%), by the POP candle's colour; before commission")
for gname, pool in (("the real POP alerts of 11-27 and 11-30", [a for a in POOL if a['day'] in REAL_DAYS]), ("every POP of the alerts file", POOL)):
    if not pool:
        continue
    green_a = lambda a: narrow_a(a) and pop_green(a)
    red_a = lambda a: narrow_a(a) and not pop_green(a)
    back_table(f"{gname}, inside the ranges", (
        touched("the helper's rule, the POP's exit (stop −10%)", pool, narrow_a, sl=10.0, below=True),
        touched("…and the POP candle green (the operator's rule)", pool, green_a, sl=10.0, below=True),
        touched("…the POP candle not green (what the rule leaves out)", pool, red_a, sl=10.0, below=True),
        touched_plain("the helper's rule, +10% / −10%", pool, narrow_a, 10, 10, below=True),
        touched_plain("…and the POP candle green", pool, green_a, 10, 10, below=True),
        touched_plain("…the POP candle not green", pool, red_a, 10, 10, below=True),
        touched("no band limit, the POP candle green; the POP's exit", pool, pop_green, sl=10.0, below=True),
        touched("no band limit, the POP candle not green; the POP's exit", pool, lambda a: not pop_green(a), sl=10.0, below=True),
    ))

# ---- 4m: the BK as the helper buys it (2026-12-01, `auto.backBuy`, `auto.backNeedGreenPop`). The operator, the same day:
# "Can we measure BK with these rules, with the today and yesterday data?" Every rule of the helper's BK channel: a yellow
# POP; the touch of the line (the basis as the candle before left it) within 10 candles; the touch's price under the POP
# alert's; the POP's band no wider than 9.6% (the alert's own `bbw` when it has one, else read off the candles); the POP
# candle green (the alert's `body` when it has one, script v54, else close over open on the candles); the touch's price
# at least $0.50 and its candle inside the ranges; one BK a ticker a day and five a range. The exit is the POP's (a
# quarter at +10%, the stop −10% and to the entry at +10%, the rest trailing 20%). The helper buys at the ask + 3% a
# few seconds after the alert, which sits at the line: the fill is somewhere above the line, so the rows after the
# first one price it 1% and 2% higher. Run with --tws to read the helper's own TWS candles where it saved them.
BK_MAX_CANDLES, BK_PER_RANGE = 10, 5


def bk_green(a):
    if a.get('body') is not None:
        return a['body'] > 0
    row = a['rows'][a['i']]
    return row[4] > row[1]


def bk_band(a):
    return a['alert_bw'] if a.get('alert_bw') is not None else a['bw']


def bk_rule(pool, extra=0.0, bracket=None, kind='line', green=True, band=True, under=True):
    """The helper's BK rule on `pool` → (candidates, trades). `extra`: the buy that many % above the line."""
    cand = []
    for a in pool:
        hit = find_bk(a)[kind]
        if hit is None or hit[0] - a['i'] > BK_MAX_CANDLES:
            continue
        k, level = hit
        if under and not level < a['price']:
            continue
        if band and (bk_band(a) is None or bk_band(a) > BAND_MAX):
            continue
        if green and not bk_green(a):
            continue
        if level < args.minprice or not any(lo <= minute_of(a['rows'][k][0]) < hi for lo, hi in RANGES):
            continue
        cand.append((a, k, level))
    cand.sort(key=lambda it: it[0]['rows'][it[1]][0])
    taken, per_range, out = set(), collections.Counter(), []
    for a, k, level in cand:
        rng = next(r for r in RANGES if r[0] <= minute_of(a['rows'][k][0]) < r[1])
        if (a['ticker'], a['day']) in taken or per_range[(a['day'], rng)] >= BK_PER_RANGE:
            continue
        taken.add((a['ticker'], a['day']))
        per_range[(a['day'], rng)] += 1
        E = level * (1 + extra / 100)
        t = touch_plain(a, k, E, *bracket) if bracket else touch_result(a, k, E, 10.0)
        t['level'] = level
        out.append(t)
    return cand, out


print(f"\n4m) The BK as the helper buys it: every rule of its BK channel, the POP's exit; before commission"
      f"{' (TWS candles where the helper saved them, Yahoo elsewhere)' if args.tws else ' (Yahoo candles)'}")
for gname, pool in [(f"{d}", [a for a in POOL if a['day'] == d]) for d in DAYS] + ([(f"all {len(DAYS)} days", POOL)] if len(DAYS) > 1 else []):
    rows_ = []
    for label, kw in (("the helper's rule, bought at the line", {}),
                      ("…bought 1% above the line", dict(extra=1.0)),
                      ("…bought 2% above the line", dict(extra=2.0)),
                      ("…at the line, under +10% / −10% in place of the POP's exit", dict(bracket=(10, 10))),
                      ("without the green POP (the rule of the morning)", dict(green=False)),
                      ("without the band's limit", dict(band=False)),
                      ("without 'under the POP's price'", dict(under=False)),
                      ("only the three rules first asked (10 candles, under the POP, the POP's exit)", dict(green=False, band=False))):
        cand, trs = bk_rule(pool, **kw)
        rows_.append((label, len(cand), trs))
    back_table(f"{gname}: {len(pool)} yellow POPs on the candles, inside the ranges", rows_)
print(f"\n  The helper's rule, bought at the line, one by one; times in {args.tz}; 'quarter' = the take-profit of a quarter at +10%")
print(f"  {'date':<11}{'ticker':<7}{'POP':>6} {'alert':>8} {'band':>6} {'body':>6} | {'BK':>6} {'after':>5} {'line':>8} | {'quarter':>7} | {'out':>6} {'at':>8} {'how':<27} {'result':>7}")
for t in sorted(bk_rule(POOL)[1], key=lambda t: t['a']['rows'][t['k']][0]):
    a = t['a']
    row = a['rows'][a['i']]
    body = a['body'] if a.get('body') is not None else (row[4] / row[1] - 1) * 100
    day = datetime.datetime.fromtimestamp(a['rows'][a['i']][0], TZ)
    print(f"  {day:%Y-%m-%d} {a['ticker']:<7}{clock(a, a['i']):>6} {a['price']:>8.4g} {bk_band(a):>5.1f}% {body:>+5.1f}% | {clock(a, t['k']):>6} {t['k'] - a['i']:>4}c {t['level']:>8.4g} | "
          f"{(clock(a, t['half_k']) if t['half_k'] is not None else '—'):>7} | {clock(a, t['exit_k']):>6} {t['exit_px']:>8.4g} {t['how']:<27} {t['pct']:>+6.1f}%")

# ---- 4n: what sorts the BK's losers. The operator, 2026-12-01, after 4m: "what indicator or filter should we apply to
# reduce those losses? What can you suggest?" Five of 4m's six losers are the full −10% stop. Two kinds of answer, both
# shown on 4m's trades (the helper's rule, bought at the line), described rather than fitted (16 trades on 3 days):
#   the exit   the BK's own idea is that the basis holds: sell at a 1m close under it (or 2% under it), the POP's exit
#              otherwise; or the POP's exit with the stop at −5%
#   the touch  readings known at the touch: candles since the POP; how far the line is under the POP's price; whether
#              the basis was still rising; the pullback's volume (the candles between the POP candle and the touch,
#              their average against the POP candle's; TWS candles only); the line against the session VWAP (TWS
#              candles from 04:00, hlc3); the touch candle's open against the line; the hour
def play_bk(a, k, E, sl=10.0, cut=None):
    """4m's buy at the line in candle k, the POP's exit; with `cut` (a %) also sold at the first 1m close under the
    basis less `cut` %, the touch candle's own close included."""
    rows, L = a['rows'], lines(a['ticker'], a['day'])
    stop = E * (1 - sl / 100)
    if rows[k][3] <= stop:
        return dict(pct=(stop * (1 - args.slip / 100) / E - 1) * 100, how='stop', exit_k=k)
    hi, size, banked = E, 1.0, 0.0

    def moved(h):
        nonlocal hi, size, banked, stop
        if size == 1.0 and h >= E * (1 + args.half / 100):
            banked, size = args.portion * args.half, 1.0 - args.portion
        hi = max(hi, h)
        g = (hi / E - 1) * 100
        if g >= args.lock:
            stop = max(stop, E)
        if g >= args.half:
            stop = max(stop, hi * (1 - 20 / 100))

    def under(m):
        b = L[rows[m][0]][0]
        return cut is not None and b is not None and rows[m][4] < b * (1 - cut / 100)

    moved(rows[k][4])
    if under(k):
        return dict(pct=banked + size * (rows[k][4] * (1 - args.slip / 100) / E - 1) * 100, how='close under the basis', exit_k=k)
    for m in range(k + 1, len(rows)):
        o, h, l, c = rows[m][1:5]
        if l <= stop:
            px = min(stop, o)
            return dict(pct=banked + size * (px * (1 - args.slip / 100) / E - 1) * 100, how='stop', exit_k=m)
        moved(h)
        if under(m):
            return dict(pct=banked + size * (c * (1 - args.slip / 100) / E - 1) * 100, how='close under the basis', exit_k=m)
    return dict(pct=banked + size * (rows[-1][4] / E - 1) * 100, how='held', exit_k=len(rows) - 1)


def bk_reads(a, k, level):
    rows, i, L = a['rows'], a['i'], lines(a['ticker'], a['day'])
    b1, b2 = L[rows[k - 1][0]][:2]
    vol = lambda m: TWS_VOL.get((a['ticker'], rows[m][0]))
    pv, between = vol(i), [vol(m) for m in range(i + 1, k)]
    pull_vol = (statistics.fmean(between) / pv) if pv and between and None not in between else None
    day0 = datetime.datetime.combine(a['day'], datetime.time(4), ET).timestamp()
    num_, den_ = 0.0, 0.0
    for m in range(0, k):
        if rows[m][0] >= day0 and vol(m) is not None:
            num_ += (rows[m][2] + rows[m][3] + rows[m][4]) / 3 * vol(m)
            den_ += vol(m)
    vwap = num_ / den_ if den_ > 0 and all(vol(m) is not None for m in range(max(0, k - 5), k)) else None
    return dict(since=k - i, depth=(level / a['price'] - 1) * 100, basis_up=(b1 is not None and b2 is not None and b1 > b2),
                pull_vol=pull_vol, vs_vwap=((level / vwap - 1) * 100 if vwap else None), open_vs=(rows[k][1] / level - 1) * 100,
                rth=minute_of(rows[k][0]) >= 570)


print(f"\n4n) What sorts the BK's losers: 4m's trades (the helper's rule, bought at the line) under other exits, and by what was known at the touch; before commission")
trs = sorted(bk_rule(POOL)[1], key=lambda t: t['a']['rows'][t['k']][0])
exits = (("the POP's exit, stop −10% (as set)", dict()), ("…stop −5%", dict(sl=5.0)), ("…and sold at a close under the basis", dict(cut=0.0)),
         ("…and sold at a close 2% under the basis", dict(cut=2.0)), ("…stop −5% and a close 2% under the basis", dict(sl=5.0, cut=2.0)))
res = {label: [play_bk(t['a'], t['k'], t['level'], **kw) for t in trs] for label, kw in exits}
print(f"  {'exit':<52}{'trades':>7} {'in profit':>9} {'stopped':>8} {'avg':>8} {'worst':>7} {'sum on $400':>12} {'no best 2':>10}")
for label, _ in exits:
    pct = sorted((r['pct'] for r in res[label]), reverse=True)
    if not pct:
        continue
    print(f"  {label:<52}{len(pct):>7} {100 * sum(x > 0 for x in pct) / len(pct):>8.0f}% {sum(r['how'] == 'stop' for r in res[label]):>8} "
          f"{statistics.fmean(pct):>+7.2f}% {pct[-1]:>+6.1f}% {sum(4 * x for x in pct):>+11.0f}$ {sum(4 * x for x in pct[2:]):>+9.0f}$")
print(f"\n  One by one, times in {args.tz}: what was known at the touch, and the result under three exits")
print(f"  {'date':<11}{'ticker':<7}{'touch':>6} {'since':>5} {'depth':>6} {'basis':>6} {'pullvol':>8} {'vsVWAP':>7} {'open':>6} {'hour':>5} | "
      f"{'as set':>7} {'close<b':>8} {'-5%,2%':>7}")
reads = []
for n, t in enumerate(trs):
    a = t['a']
    r = bk_reads(a, t['k'], t['level'])
    reads.append(r)
    day = datetime.datetime.fromtimestamp(a['rows'][t['k']][0], TZ)
    f = lambda x, fmt: (fmt.format(x) if x is not None else '—')
    print(f"  {day:%Y-%m-%d} {a['ticker']:<7}{clock(a, t['k']):>6} {r['since']:>4}c {r['depth']:>+5.1f}% {('up' if r['basis_up'] else 'down'):>6} "
          f"{f(r['pull_vol'], '{:>7.2f}x'):>8} {f(r['vs_vwap'], '{:>+6.1f}%'):>7} {r['open_vs']:>+5.1f}% {('RTH' if r['rth'] else 'pre'):>5} | "
          f"{res[exits[0][0]][n]['pct']:>+6.1f}% {res[exits[2][0]][n]['pct']:>+7.1f}% {res[exits[4][0]][n]['pct']:>+6.1f}%")
print(f"\n  Each reading split in two, the exit as set (trades, in profit, sum on $400)")
def split(label, test):
    for name, side in (("yes", True), ("no", False)):
        sel = [res[exits[0][0]][n]['pct'] for n, r in enumerate(reads) if test(r) is side]
        if sel:
            print(f"    {label + ': ' + name:<58}{len(sel):>4} {100 * sum(x > 0 for x in sel) / len(sel):>5.0f}% {sum(4 * x for x in sel):>+7.0f}$")
split("the basis still rising at the touch", lambda r: r['basis_up'])
split("the touch within 2 candles of the POP", lambda r: r['since'] <= 2)
split("the line within 7% of the POP's price", lambda r: r['depth'] > -7)
split("the pullback's volume under half the POP candle's (TWS)", lambda r: None if r['pull_vol'] is None else r['pull_vol'] < 0.5)
split("the line over the session VWAP (TWS)", lambda r: None if r['vs_vwap'] is None else r['vs_vwap'] > 0)
split("the touch candle opened within 2% of the line", lambda r: r['open_vs'] <= 2)
split("in regular hours (09:30 New York on)", lambda r: r['rth'])
# The operator, while 4n ran: "we need to improve winrate and avarage profit". The stop at −5% and nearer take-profits
# (all the shares at once, a plain bracket from the line), all the trades and by the hour.
print(f"\n  The win rate and the average: the stop at −5%, plain brackets from the line, by the hour (trades, in profit, avg, sum on $400, without the best 2)")
variants = [("the POP's exit, stop −10% (as set)", lambda t: play_bk(t['a'], t['k'], t['level'])),
            ("the POP's exit, stop −5%", lambda t: play_bk(t['a'], t['k'], t['level'], sl=5.0))]
for tp in (3, 5, 7, 10, 15):
    variants.append((f"all at +{tp}% / −5%", lambda t, tp=tp: touch_plain(t['a'], t['k'], t['level'], tp, 5)))
variants.append(("all at +5% / −3%", lambda t: touch_plain(t['a'], t['k'], t['level'], 5, 3)))
variants.append(("all at +10% / −10%", lambda t: touch_plain(t['a'], t['k'], t['level'], 10, 10)))
# the helper buys at the ask a few seconds after the touch, not at the line: the same exits from a buy 1% and 2% higher
for up in (1, 2):
    variants.append((f"bought {up}% over the line: the POP's exit, stop −5%", lambda t, up=up: play_bk(t['a'], t['k'], t['level'] * (1 + up / 100), sl=5.0)))
    variants.append((f"bought {up}% over the line: all at +7% / −5%", lambda t, up=up: touch_plain(t['a'], t['k'], t['level'] * (1 + up / 100), 7, 5)))
    variants.append((f"bought {up}% over the line: all at +5% / −5%", lambda t, up=up: touch_plain(t['a'], t['k'], t['level'] * (1 + up / 100), 5, 5)))
for where, keep in (("every hour", lambda t: True), ("pre-market (before 09:30)", lambda t: minute_of(t['a']['rows'][t['k']][0]) < 570),
                    ("regular hours", lambda t: minute_of(t['a']['rows'][t['k']][0]) >= 570)):
    sel = [t for t in trs if keep(t)]
    print(f"   {where}: {len(sel)} trades")
    for label, fn in variants:
        pct = sorted((fn(t)['pct'] for t in sel), reverse=True)
        if pct:
            print(f"    {label:<40}{len(pct):>4} {100 * sum(x > 0 for x in pct) / len(pct):>5.0f}% {statistics.fmean(pct):>+7.2f}% {sum(4 * x for x in pct):>+7.0f}$ {sum(4 * x for x in pct[2:]):>+7.0f}$")

# ---- 4o: the BK's exit on the POPs. The operator, 2026-12-01, once the BK had its own exit (all the shares at +7%, the
# stop at −5%): "can we measure POPs with this exit rule, and compare results with current one?" The POP's entry as set
# (the waiting buy --off above the alert, its 5 minutes), its rules (the ranges, the two conditions, the floor), one
# trade a ticker a day; the exit as set (a quarter at +10%, the stop −10% and to the entry at +10%, the rest trailing
# 20%) against plain brackets for all the shares, the BK's first.
print(f"\n4o) The POPs under the BK's exit (all at +7%, stop −5%) against their own exit as set; the waiting buy +{args.off:g}%; before commission")
for gname, pool in [(f"{d}", [a for a in POOL if a['day'] == d]) for d in DAYS] * (len(DAYS) <= 4) + ([(f"all {len(DAYS)} days", POOL)] if len(DAYS) > 1 else []):
    for wname, want in (("as set (the ranges and the two conditions)", lambda a: in_range(a) and conditions(a)), ("every yellow POP in the ranges", in_range)):
        n_alerts = sum(1 for a in pool if want(a))
        rows_ = [("the exit as set (a quarter at +10%, stop −10% → entry at +10%, trail 20%)", n_alerts, plain_trades(pool, want, 'stop'))]
        for tp, sl in ((7, 5), (5, 5), (10, 5), (15, 5), (7, 7), (10, 10)):
            rows_.append((f"all at +{tp}% / −{sl}%{' (the BK exit)' if (tp, sl) == (7, 5) else ''}", n_alerts, plain_trades(pool, want, 'stop', tp=tp, sl=sl)))
        back_table(f"{gname}: {wname}", rows_)

# ---- 4p: an exit for the BK shaped like the POP's. The operator, 2026-12-01, keeping the POP's exit: "we need to
# improve BKs even further. I'm sure it can be imporve as our POP's exit rule". 4m's trades (the helper's rule, bought
# at the line) under a grid of exits of the POP's shape: a part of the shares sold at a target, the stop under the buy,
# moved to the buy once the price has gained `lock` %, and (once the target has traded) trailing `trail` % under the
# highest price; a part of 1 is the plain bracket the helper has now (all at +7%, stop −5%). Printed as `4p,` lines
# (one per exit) for a second script to set the two alert files side by side.
def play_bk_x(a, k, E, sl=5.0, tp=7.0, portion=1.0, lock=None, trail=None):
    rows = a['rows']
    stop = E * (1 - sl / 100)
    if rows[k][3] <= stop:
        return (stop * (1 - args.slip / 100) / E - 1) * 100
    hi, size, banked = E, 1.0, 0.0

    def moved(h):
        nonlocal hi, size, banked, stop
        if size == 1.0 and h >= E * (1 + tp / 100):
            banked, size = portion * tp, 1.0 - portion
        hi = max(hi, h)
        g = (hi / E - 1) * 100
        if lock is not None and g >= lock:
            stop = max(stop, E)
        if trail is not None and g >= tp:
            stop = max(stop, hi * (1 - trail / 100))

    moved(rows[k][4])
    if size <= 1e-9:
        return banked
    for m in range(k + 1, len(rows)):
        o, h, l, c = rows[m][1:5]
        if l <= stop:
            return banked + size * (min(stop, o) * (1 - args.slip / 100) / E - 1) * 100
        moved(h)
        if size <= 1e-9:
            return banked
    return banked + size * (rows[-1][4] / E - 1) * 100


bk_trs = sorted(bk_rule(POOL)[1], key=lambda t: t['a']['rows'][t['k']][0])
grid = [("all at +7%, stop −5% (the helper's now)", dict(tp=7, portion=1.0))]
for tp in (5, 7, 10):
    for portion in (0.25, 0.5, 0.75):
        for lock in (None, 3, 5):
            for trail in (10, 15, 20):
                grid.append((f"{int(portion * 100)}% at +{tp}%, stop −5%{f' → entry at +{lock}%' if lock else ''}, trail {trail}%",
                             dict(tp=tp, portion=portion, lock=lock, trail=trail)))
for sl in (4, 6, 7):
    grid.append((f"all at +7%, stop −{sl}%", dict(tp=7, portion=1.0, sl=sl)))
print(f"\n4p) Exits of the POP's shape for the BK on 4m's {len(bk_trs)} trades (bought at the line); before commission; `4p,` lines: exit, trades, in profit %, avg %, sum $, without the best 2 $")
for label, kw in grid:
    pct = sorted((play_bk_x(t['a'], t['k'], t['level'], **kw) for t in bk_trs), reverse=True)
    if pct:
        print(f"4p,{label},{len(pct)},{100 * sum(x > 0 for x in pct) / len(pct):.0f},{statistics.fmean(pct):.2f},{sum(4 * x for x in pct):.0f},{sum(4 * x for x in pct[2:]):.0f}")

# ---- 4q: the BK's entry, target and time. 4p found no exit of the POP's shape better than the plain +7% / −5% for
# the BK (a pullback to the line seldom runs like a pop). Three other places to look, on 4m's trades:
#   a lower buy      a limit 1–3% under the line, working through the touch candle and the next (the helper's 60 s);
#                    a BK whose price does not come down to it is not bought
#   the bounce's own target   all the shares at the run's high (the highest high from the POP candle to the touch), or
#                    at whichever of that and +7% is nearer
#   a time stop      sold at a candle's close once so many candles have passed since the buy with neither exit reached
def play_gen(a, m, E, stop_px, target_px, tmax=None):
    """Bought at E inside candle m (after the price came down to it); a plain bracket at absolute prices, and a time stop."""
    rows = a['rows']
    if rows[m][3] <= stop_px:
        return (stop_px * (1 - args.slip / 100) / E - 1) * 100
    if rows[m][4] >= target_px:
        return (target_px / E - 1) * 100
    for j in range(m + 1, len(rows)):
        o, h, l, c = rows[j][1:5]
        if l <= stop_px:
            return (min(stop_px, o) * (1 - args.slip / 100) / E - 1) * 100
        if h >= target_px:
            return (target_px / E - 1) * 100
        if tmax is not None and j - m >= tmax:
            return (c * (1 - args.slip / 100) / E - 1) * 100
    return (rows[-1][4] / E - 1) * 100


def bk_variant(t, under=0.0, target='7', tmax=None, sl=5.0, tp=7.0):
    a, k, L = t['a'], t['k'], t['level']
    E = L * (1 - under / 100)
    m = next((j for j in (k, k + 1) if j < len(a['rows']) and a['rows'][j][3] <= E), None)
    if m is None:
        return None                                             # not filled: no trade
    run_hi = max(r[2] for r in a['rows'][a['i']:k])             # the run's high before the touch
    if target == '7':
        tgt = E * (1 + tp / 100)
    elif target == 'high':
        tgt = run_hi
    else:                                                       # 'nearer': the nearer of the run's high and +7%
        tgt = min(run_hi, E * (1 + tp / 100))
    if not tgt > E:
        return None
    return play_gen(a, m, E, E * (1 - sl / 100), tgt, tmax)


print(f"\n4q) The BK's entry, target and time on 4m's {len(bk_trs)} trades; before commission; `4q,` lines: variant, trades, in profit %, avg %, sum $, without the best 2 $")
variants_q = [("at the line, all at +7%, stop −5% (the helper's now)", {})]
for under in (1, 2, 3):
    variants_q.append((f"a buy {under}% under the line, all at +7%, stop −5%", dict(under=under)))
variants_q.append(("at the line, all at the run's high, stop −5%", dict(target='high')))
variants_q.append(("at the line, all at the nearer of the run's high and +7%, stop −5%", dict(target='nearer')))
for tmax in (5, 10, 15, 30):
    variants_q.append((f"at the line, all at +7%, stop −5%, out after {tmax} candles", dict(tmax=tmax)))
variants_q.append(("a buy 1% under the line, all at +7%, stop −5%, out after 15 candles", dict(under=1, tmax=15)))
for label, kw in variants_q:
    got = [bk_variant(t, **kw) for t in bk_trs]
    pct = sorted((x for x in got if x is not None), reverse=True)
    if pct:
        print(f"4q,{label},{len(pct)},{100 * sum(x > 0 for x in pct) / len(pct):.0f},{statistics.fmean(pct):.2f},{sum(4 * x for x in pct):.0f},{sum(4 * x for x in pct[2:]):.0f}")

# ---- 4r: the MACD on the BK at the touch. The operator, 2026-12-01: "can we measure using 'The touch of the basis' and
# applying MACD filter with default 12/26/9?" (their 3/12/5 is red at every touch, 4j; their recreated alert runs 12 26 9,
# and every BACK's message carries the MACD as it stood at the touch, `green 0/1`). 4m's trades under the helper's exit
# now (all at +7%, stop −5%), split by the MACD (`--macd`, default 12,26,9): at the touch itself (the line's price as the
# forming candle's close: what the script reads then and sends), and as the candle before the touch closed.
print(f"\n4r) The MACD ({MACD_FAST} {MACD_SLOW} {MACD_SIG}) on 4m's {len(bk_trs)} BK trades, all at +7%, stop −5%; before commission; "
      f"`4r,` lines: rows, trades, in profit %, avg %, sum $, without the best 2 $")
for label, keep in (("no MACD asked (the helper's now)", lambda bk: True),
                    ("the MACD green at the touch itself (the message's `green 1`)", lambda bk: bk['line_green_live'] is True),
                    ("…not green at the touch", lambda bk: bk['line_green_live'] is False),
                    ("the MACD green as the candle before the touch closed", lambda bk: bk['line_green_prev'] is True),
                    ("…not green then", lambda bk: bk['line_green_prev'] is False)):
    pct = sorted((play_bk_x(t['a'], t['k'], t['level'], tp=7, portion=1.0) for t in bk_trs if keep(find_bk(t['a']))), reverse=True)
    if pct:
        print(f"4r,{label},{len(pct)},{100 * sum(x > 0 for x in pct) / len(pct):.0f},{statistics.fmean(pct):.2f},{sum(4 * x for x in pct):.0f},{sum(4 * x for x in pct[2:]):.0f}")
    else:
        print(f"4r,{label},0,0,0,0,0")

# ---- 4s: the gray POPs and a second trade a stock. The operator, 2026-12-01, with JEM's chart (+800% on the day; the
# helper's one trade, the yellow POP of 07:26 New York, was stopped at −10.9%): "JEM is almost 800%, but we got -10%".
# Every POP of JEM's run after 09:50 was gray (the volume test: under 10× the 20 candles before, the stock already
# trading heavily), and the one-trade-a-stock rule would have kept out even a yellow one. The POP rule as set (the
# waiting buy, the ranges, the two conditions, the floor, the exit) on the gray POPs, and with a second (third) trade of
# a stock allowed once its trade before has ended.
def trades_multi(pool, want, per_day=1):
    out, last_exit, count = [], {}, collections.Counter()
    for a in sorted(pool, key=lambda a: a['ts']):
        key = (a['ticker'], a['day'])
        if not want(a) or count[key] >= per_day or a['ts'] <= last_exit.get(key, 0):
            continue
        e = enter_stop(a, args.off)
        if e is None:
            continue
        j, E, same = e
        res = play(a, j, E, same, half=args.half, lock=args.lock)
        count[key] += 1
        last_exit[key] = a['rows'][res['exit_k']][0] + 60
        out.append(dict(a=a, j=j, E=E, **res))
    return out


gray_placed = [a for a in ALERTS if a['weak'] and a['price'] is not None and a['price'] >= args.minprice and place(a) is not None]
rule = lambda a: in_range(a) and conditions(a)
in_play = lambda a: a['tv_rv1'] is not None and a['tv_rv1'] >= 50000
rv_ok = lambda a: not a['on_list'] or a['rv1'] is None or a['rv1'] >= RV_MIN
print(f"\n4s) The gray POPs and a second trade a stock: the POP rule as set (the waiting buy +{args.off:g}%, the ranges, the two conditions, the exit); "
      f"{len(POOL)} yellow and {len(gray_placed)} gray POPs on the candles; before commission")
for gname, days in [(f"{d}", {d}) for d in DAYS] + [(f"all {len(DAYS)} days", set(DAYS))]:
    Y = [a for a in POOL if a['day'] in days]
    G = [a for a in gray_placed if a['day'] in days]
    rows_ = [("the yellow POPs, one trade a stock (as set)", sum(1 for a in Y if rule(a)), trades_multi(Y, rule)),
             ("the gray POPs alone, one trade a stock", sum(1 for a in G if rule(a)), trades_multi(G, rule)),
             ("…the gray ones with the script's RVol 1m 50,000%+ ('in play')", sum(1 for a in G if rule(a) and in_play(a)), trades_multi(G, lambda a: rule(a) and in_play(a))),
             ("yellow and gray, one trade a stock", sum(1 for a in Y + G if rule(a)), trades_multi(Y + G, rule)),
             ("the yellow POPs, up to 2 trades a stock (the second once the first has ended)", sum(1 for a in Y if rule(a)), trades_multi(Y, rule, 2)),
             ("yellow, and gray 'in play', up to 2 trades a stock", sum(1 for a in Y + G if rule(a) and (not a['weak'] or in_play(a))),
              trades_multi(Y + G, lambda a: rule(a) and (not a['weak'] or in_play(a)), 2)),
             ("yellow and gray, up to 3 trades a stock", sum(1 for a in Y + G if rule(a)), trades_multi(Y + G, rule, 3)),
             # OMH, the same day (the operator: "OMH as well"): its yellow POP of 09:36 New York was skipped for a pop of
             # 10.9% (the condition asks 12%), and it ran from 4.69 to 11.5
             ("the yellow POPs with no pop-size condition (the RVol one kept), one trade a stock", sum(1 for a in Y if in_range(a) and rv_ok(a)),
              trades_multi(Y, lambda a: in_range(a) and rv_ok(a))),
             ("the yellow POPs with neither condition, one trade a stock", sum(1 for a in Y if in_range(a)), trades_multi(Y, in_range))]
    back_table(gname, rows_)
jem = [t for t in trades_multi(POOL + gray_placed, rule, 3) if t['a']['ticker'] == 'JEM']
jem += [t for t in trades_multi(POOL, in_range) if t['a']['ticker'] == 'OMH' and t['a']['day'] == DAYS[-1]]
for t in jem:
    a = t['a']
    print(f"    {a['ticker']} {'gray' if a['weak'] else 'yellow'} POP {clock(a, a['i'])} at {a['price']}: bought {t['E']:.4g} at {clock(a, t['j'])}, {t['how']} at {clock(a, t['exit_k'])} ({t['exit_px']:.4g}): {t['pct']:+.1f}%")

# ---- 4t: the pop-size condition's number. The operator, 2026-12-01, after 4s: "what if decrease 12% rule to 10%?" The
# script sends a POP only once the pop is 10% over the basis (its own `ppUp`), so 10% asks nothing. The POP rule as set
# (the ranges, the list's RVol, the floor, the waiting buy, the exit), one trade a stock, at each number.
print(f"\n4t) The pop-size condition (the alert's `ran` at least so many %), the rest of the POP rule as set; one trade a stock; before commission")
rows_t = []
for x in (10, 11, 12, 13, 15):
    want = lambda a, x=x: in_range(a) and (not a['on_list'] or a['rv1'] is None or a['rv1'] >= RV_MIN) and a['ran'] is not None and a['ran'] >= x - 1e-9
    rows_t.append((f"the pop {x}%+ over the basis{' (as set)' if x == 12 else ' (asks nothing: every POP is)' if x == 10 else ''}",
                   sum(1 for a in POOL if want(a)), trades_multi(POOL, want)))
back_table(f"{DAYS[0]} → {DAYS[-1]} ({len(DAYS)} days)", rows_t)
for d in DAYS[-3:]:
    print(f"    {d}: " + "; ".join(f"{x}%: {len(tr)} trades {sum(4 * t['pct'] for t in tr):+.0f}$" for x, (_, _, tr) in
                                  zip((10, 11, 12, 13, 15), [(l, c, [t for t in trs if t['a']['day'] == d]) for l, c, trs in rows_t])))

# ---- 4u: the candle after the POP over the band, bought at its close. The operator, 2026-12-02: "with our current
# conditions and settings, we add upper row of bollingerbands to 1min chart, and we check every POP, and check if the
# next candle after the POP closes above that bb upper row …", then: "when the next candle closes above the upper row,
# we enter right at the close, exit rules the same as current one". BB(20, 2) on the 1m closes (the chart's "BB 20 SMA
# close 2"; last week's candles in front, so a Monday's first minutes have a band). The POP rule as set otherwise (the
# ranges, the two conditions, the floor, one trade a stock); bought at that candle's close, the exit as set measured from
# it (a quarter at +10%, the stop −10% and to the entry at +10%, the rest trailing 20%). For comparison: the POPs as now
# (the waiting buy +--off), the same POPs bought at the next candle's close whatever it did, and what the rule leaves out.
def over_band(a, k):
    """The candle k closed over the upper line of BB(20, 2) on the 1m closes; None when there is no such candle or band."""
    if k >= len(a['rows']):
        return None
    up = upper_line(a['ticker'], a['day'], 20).get(a['rows'][k][0])
    return None if up is None else a['rows'][k][4] > up


def trades_close(pool, want):
    """One trade a stock: bought at the close of the candle after the POP candle, the exit as set."""
    seen, out = set(), []
    for a in sorted(pool, key=lambda a: a['ts']):
        key, k = (a['ticker'], a['day']), a['i'] + 1
        if key in seen or not want(a) or k >= len(a['rows']):
            continue
        seen.add(key)
        E = a['rows'][k][4]
        out.append(dict(a=a, j=k, E=E, **play(a, k, E, E, half=args.half, lock=args.lock, inside=False)))
    return out


rule_u = lambda a: in_range(a) and conditions(a)
next_over = lambda a: over_band(a, a['i'] + 1) is True
next_not = lambda a: over_band(a, a['i'] + 1) is False
print(f"\n4u) The candle after the POP closing over BB(20, 2)'s upper line on the 1m chart, bought at that close; the POP rule and exit as set; before commission")
for gname, days in [(f"{d}", {d}) for d in DAYS[-3:]] * (len(DAYS) <= 4) + [(f"{DAYS[0]} → {DAYS[-1]} ({len(DAYS)} days)", set(DAYS))]:
    P = [a for a in POOL if a['day'] in days]
    n = lambda f: sum(1 for a in P if rule_u(a) and f(a))
    back_table(gname, (
        (f"as now: every POP, the waiting buy +{args.off:g}%", n(lambda a: True), trades_multi(P, rule_u)),
        ("asked: the next candle closes over the band, bought at that close", n(next_over), trades_close(P, lambda a: rule_u(a) and next_over(a))),
        ("…every POP bought at the next candle's close, the band not asked", n(lambda a: True), trades_close(P, rule_u)),
        ("…the POPs it leaves out (the next candle at or under the band), bought at that close", n(next_not), trades_close(P, lambda a: rule_u(a) and next_not(a))),
        (f"…the POPs it takes, bought as now (the waiting buy +{args.off:g}%)", n(next_over), trades_multi(P, lambda a: rule_u(a) and next_over(a))),
        (f"…the POPs it leaves out, bought as now", n(next_not), trades_multi(P, lambda a: rule_u(a) and next_not(a))),
    ))
print(f"\n  The asked rule, one by one; times in {args.tz}")
for t in sorted(trades_close(POOL, lambda a: rule_u(a) and next_over(a)), key=lambda t: t['a']['ts']):
    a = t['a']
    day = datetime.datetime.fromtimestamp(a['rows'][a['i']][0], TZ)
    nxt = a['rows'][t['j']]
    up = upper_line(a['ticker'], a['day'], 20).get(nxt[0])
    print(f"    {day:%Y-%m-%d} {a['ticker']:<6} POP {clock(a, a['i'])} at {a['price']:.4g} | next candle {clock(a, t['j'])}: o {nxt[1]:.4g} h {nxt[2]:.4g} "
          f"l {nxt[3]:.4g} c {nxt[4]:.4g}, BB upper {up:.4g} | bought {t['E']:.4g}; {t['how']} at {clock(a, t['exit_k'])} ({t['exit_px']:.4g}): {t['pct']:+.1f}%")

# ---- 4v: stepped trails, and the band's candle + 5%. The operator, 2026-12-02: "can we do conditional trails? For
# example, 5% trail till +15% and when price hits the 15% change trail to 10%, and after 30-40% change it to 20%? Also,
# lets change enter rule from candle close to candle close + 5%". The trail as steps on the highest price so far: 5%
# under it, 10% once the trade has been +15%, 20% once it has been +30% (or +40%); the quarter at +10% and the stop to the
# entry at +10% kept. Two readings of "till +15%": the steps run from the buy (so the stop starts 5% under it, not 10%),
# or from +10% as the trail does now (−10% until then). Entries: as now (the waiting buy +--off over the POP's price);
# the candle after the POP closing over BB(20, 2)'s upper line, bought at that close (4u); and that close + 5%, a buy
# waiting 5% over the close for its 5 minutes, its limit 1% over that. One trade a stock, the POP rule as set.
def play_steps(a, j, E, same, steps, inside=True, sl=10.0, half=10.0, lock=10.0):
    """The exit as set with the trail in `steps`, [(gain %, trail %), …] by rising gain: the trail of the highest step
    the trade's best gain has reached; no step reached = no trail yet. Never lowers the stop."""
    rows = a['rows']
    stop = E * (1 - sl / 100)
    hi, size, banked = E, 1.0, 0.0
    kind = lambda: 'stop' if stop < E * 0.9999 else ('stop at the entry' if stop <= E * 1.0001 else 'trailing stop')

    def moved(h):
        nonlocal hi, size, banked, stop
        if size == 1.0 and h >= E * (1 + half / 100):
            banked, size = args.portion * half, 1.0 - args.portion
        hi = max(hi, h)
        g = (hi / E - 1) * 100
        if g >= lock:
            stop = max(stop, E)
        tr = None
        for at, pct in steps:
            if g >= at:
                tr = pct
        if tr is not None:
            stop = max(stop, hi * (1 - tr / 100))

    start = j + 1
    if inside and rows[j][1] >= E * 0.99999:
        start = j
    else:
        moved(rows[j][2] if inside else same)
        if same <= stop:
            return dict(pct=banked + size * (stop * (1 - args.slip / 100) / E - 1) * 100, how=kind(), exit_k=j, exit_px=stop)
    for k in range(start, len(rows)):
        o, h, l, c = rows[k][1:5]
        if l <= stop:
            px = min(stop, o)
            return dict(pct=banked + size * (px * (1 - args.slip / 100) / E - 1) * 100, how=kind(), exit_k=k, exit_px=px)
        moved(h)
    return dict(pct=banked + size * (rows[-1][4] / E - 1) * 100, how='held to the end of the day', exit_k=len(rows) - 1, exit_px=rows[-1][4])


def entry_v(a, how):
    """→ (j, E, same, inside) or None. how: 'now' | 'band_close' | 'band_close5'."""
    rows, i = a['rows'], a['i']
    if how == 'now':
        e = enter_stop(a, args.off)
        return None if e is None else (e[0], e[1], e[2], True)
    if i + 1 >= len(rows) or over_band(a, i + 1) is not True:
        return None
    if how == 'band_close':
        return (i + 1, rows[i + 1][4], rows[i + 1][4], False)
    level = rows[i + 1][4] * 1.05
    for k in range(i + 2, min(len(rows), i + 2 + args.valid)):
        if rows[k][2] >= level:
            px = max(level, rows[k][1])
            return (k, px, rows[k][4], True) if px <= level * (1 + args.gap / 100) else None
    return None


def trades_v(pool, entry, steps):
    seen, out = set(), []
    for a in sorted(pool, key=lambda a: a['ts']):
        key = (a['ticker'], a['day'])
        if key in seen or not rule_u(a):
            continue
        e = entry_v(a, entry)
        if e is None:
            continue
        seen.add(key)
        j, E, same, inside = e
        out.append(dict(a=a, j=j, E=E, **play_steps(a, j, E, same, steps, inside=inside)))
    return out


EXITS_V = (("as now: trail 20% from +10%", [(10, 20)]),
           ("steps from the buy: 5%, 10% from +15%, 20% from +30%", [(0, 5), (15, 10), (30, 20)]),
           ("steps from the buy: 5%, 10% from +15%, 20% from +40%", [(0, 5), (15, 10), (40, 20)]),
           ("steps from +10%: 5%, 10% from +15%, 20% from +30%", [(10, 5), (15, 10), (30, 20)]),
           ("steps from +10%: 5%, 10% from +15%, 20% from +40%", [(10, 5), (15, 10), (40, 20)]))
ENTRIES_V = (("now", f"as now (the waiting buy +{args.off:g}%)"), ("band_close", "the band's candle, its close"), ("band_close5", "the band's candle, its close + 5%"))
print(f"\n4v) Stepped trails and the band's candle + 5%; the POP rule as set; before commission; `4v,` lines: entry | exit, trades, in profit %, avg %, sum $, without the best 2 $")
for ekey, ename in ENTRIES_V:
    for xname, steps in EXITS_V:
        trs = trades_v(POOL, ekey, steps)
        pct = sorted((t['pct'] for t in trs), reverse=True)
        if pct:
            print(f"4v,{ename} | {xname},{len(pct)},{100 * sum(x > 0 for x in pct) / len(pct):.0f},{statistics.fmean(pct):.2f},{sum(4 * x for x in pct):.0f},{sum(4 * x for x in pct[2:]):.0f}")
        else:
            print(f"4v,{ename} | {xname},0,0,0,0,0")

# ---- 4w: what the band said at the POP. The operator, 2026-12-02, with BB(20, 2) on four charts (BIAF and LAES riding
# the upper line as the band opens; LICN one candle far over a flat narrow band, then back inside; OMH swinging inside a
# wide band): "how can we improve it?" Readings known at the POP candle's close, on BB(20, 2) of the 1m closes (last
# week's candles in front): the upper line rising over the 5 candles before the POP (a band already trending) or not; the
# middle line (SMA 20) rising over them; the POP candle's close over the upper line by more than 5% (a spike) or less;
# the band's width 3 candles before (narrow under 6.8%, wide over 9.6%). Each split under the entry and exit as set, on
# the POPs as set and on every yellow POP in the ranges.
BAND20 = {}


def band20(tk, day):
    """ts → (middle, upper) of BB(20, 2) on the 1m closes, last week's and this week's candles."""
    mon = day - datetime.timedelta(days=day.weekday())
    if (tk, mon) not in BAND20:
        rows = []
        for m in (mon - datetime.timedelta(days=7), mon):
            if (tk, m) not in WEEKS:
                WEEKS[(tk, m)] = yahoo_week(tk, m)
            rows += [r for r in WEEKS[(tk, m)] if 240 <= minute_of(r[0]) <= 1199]
        closes = [r[4] for r in rows]
        out = {}
        for i in range(19, len(rows)):
            w = closes[i - 19:i + 1]
            mid = statistics.fmean(w)
            out[rows[i][0]] = (mid, mid + 2 * statistics.pstdev(w))
        BAND20[(tk, mon)] = out
    return BAND20[(tk, mon)]


def band_reads(a):
    B, rows, i = band20(a['ticker'], a['day']), a['rows'], a['i']
    if i < 6:
        return None
    now, b1, b6 = B.get(rows[i][0]), B.get(rows[i - 1][0]), B.get(rows[i - 6][0])
    if now is None or b1 is None or b6 is None:
        return None
    return dict(up_rising=b1[1] > b6[1] * 1.001, mid_rising=b1[0] > b6[0] * 1.001, over=(rows[i][4] / now[1] - 1) * 100,
                width=a['bw'])


def split_line(label, trs):
    pct = sorted((t['pct'] for t in trs), reverse=True)
    if not pct:
        return f"    {label:<64}{0:>4}"
    return (f"    {label:<64}{len(pct):>4} {100 * sum(x > 0 for x in pct) / len(pct):>5.0f}% {statistics.fmean(pct):>+7.2f}% "
            f"{sum(4 * x for x in pct):>+7.0f}$ {sum(4 * x for x in pct[2:]):>+7.0f}$")


print(f"\n4w) What the band (BB 20, 2, 1m) said at the POP, under the entry and exit as set; before commission (trades, in profit, avg, sum on $400, without the best 2)")
for wname, want in (("the POPs as set (the ranges and the two conditions)", lambda a: in_range(a) and conditions(a)), ("every yellow POP in the ranges", in_range)):
    trs = trades_multi(POOL, want)
    for t in trs:
        t['band'] = band_reads(t['a'])
    known = [t for t in trs if t['band'] is not None]
    print(f"  {wname}: {len(trs)} trades, {len(known)} with the band's readings")
    print(split_line("all of them", known))
    for label, f in (("the upper line rising over the 5 candles before (a trend)", lambda b: b['up_rising']),
                     ("…not rising (flat: a squeeze or a range)", lambda b: not b['up_rising']),
                     ("the middle line (SMA 20) rising over the 5 before", lambda b: b['mid_rising']),
                     ("…not rising", lambda b: not b['mid_rising']),
                     ("the POP candle closed 5%+ over the upper line (a spike)", lambda b: b['over'] >= 5),
                     ("…0–5% over it", lambda b: 0 <= b['over'] < 5),
                     ("…at or under it", lambda b: b['over'] < 0),
                     ("the band narrow before (under 6.8%)", lambda b: b['width'] is not None and b['width'] < 6.8),
                     ("…middle (6.8–9.6%)", lambda b: b['width'] is not None and 6.8 <= b['width'] <= 9.6),
                     ("…wide (over 9.6%)", lambda b: b['width'] is not None and b['width'] > 9.6)):
        print(split_line(label, [t for t in known if f(t['band'])]))

# ---- 4x: why 4v came out as it did, and other steps. The operator, 2026-12-02: "what was the cause of this - Band
# candle's close + 5% … and this one - Steps from +10% …? Maybe we should change trail steps?" Trade by trade: the band's
# candle + 5% against the entry as now (the exit as set), and the steps from +10% against the trail as set (the entry as
# now); then other step schedules on the POPs as set and on every yellow POP in the ranges (`4x,` lines).
def by_key(trs):
    return {(t['a']['ticker'], t['a']['day']): t for t in trs}


print(f"\n4x) Why: trade by trade, the POPs as set; times in {args.tz}; pct before commission")
now_t = by_key(trades_v(POOL, 'now', [(10, 20)]))
c5_t = by_key(trades_v(POOL, 'band_close5', [(10, 20)]))
print("  the entry as now (+7% over the POP's price) against the band's candle + 5% (5% over the close of a candle after the POP that closed over the band); the exit as set")
for key in sorted(set(now_t) | set(c5_t), key=lambda k: (k[1], k[0])):
    a = (now_t.get(key) or c5_t.get(key))['a']
    f = lambda t: f"bought {t['E']:.4g} ({(t['E'] / a['price'] - 1) * 100:+.0f}% over the POP) → {t['pct']:+.1f}%" if t else "—"
    print(f"    {key[1]} {key[0]:<6} POP {a['price']:.4g} | as now: {f(now_t.get(key)):<42} | band + 5%: {f(c5_t.get(key))}")
steps_t = by_key(trades_v(POOL, 'now', [(10, 5), (15, 10), (30, 20)]))
print("  the trail as set (20% from +10%) against the steps (5% from +10%, 10% from +15%, 20% from +30%); the entry as now")
for key in sorted(now_t, key=lambda k: (k[1], k[0])):
    t0, t1 = now_t[key], steps_t.get(key)
    a = t0['a']
    hi = max(r[2] for r in a['rows'][t0['j']:])
    print(f"    {key[1]} {key[0]:<6} bought {t0['E']:.4g}, the day's high after it {hi:.4g} ({(hi / t0['E'] - 1) * 100:+.0f}%) | as set: {t0['how']} {t0['pct']:+.1f}% | "
          f"steps: {t1['how'] if t1 else '—'} {t1['pct'] if t1 else 0:+.1f}%")
SCHEDULES = (("20% from +10% (as set)", [(10, 20)]),
             ("5% from +10%, 10% from +15%, 20% from +30% (4v)", [(10, 5), (15, 10), (30, 20)]),
             ("5% from +10%, 20% from +15%", [(10, 5), (15, 20)]),
             ("5% from +10%, 20% from +20%", [(10, 5), (20, 20)]),
             ("7% from +10%, 20% from +20%", [(10, 7), (20, 20)]),
             ("10% from +10%, 20% from +20%", [(10, 10), (20, 20)]),
             ("10% from +10%, 20% from +30%", [(10, 10), (30, 20)]),
             ("10% from +10%, 15% from +15%, 20% from +30%", [(10, 10), (15, 15), (30, 20)]),
             ("15% from +10%, 20% from +30%", [(10, 15), (30, 20)]),
             ("15% from +10%, 20% from +20%", [(10, 15), (20, 20)]),
             ("10% from +10%, 20% from +20%, 25% from +50%", [(10, 10), (20, 20), (50, 25)]),
             ("20% from +10%, 25% from +50%", [(10, 20), (50, 25)]))
for wname, want in (("as set", rule_u), ("every yellow in the ranges", in_range)):
    for label, steps in SCHEDULES:
        seen, trs = set(), []
        for a in sorted(POOL, key=lambda a: a['ts']):
            key = (a['ticker'], a['day'])
            if key in seen or not want(a):
                continue
            e = entry_v(a, 'now')
            if e is None:
                continue
            seen.add(key)
            j, E, same, inside = e
            trs.append(play_steps(a, j, E, same, steps, inside=inside)['pct'])
        pct = sorted(trs, reverse=True)
        if pct:
            print(f"4x,{wname} | {label},{len(pct)},{100 * sum(x > 0 for x in pct) / len(pct):.0f},{statistics.fmean(pct):.2f},{sum(4 * x for x in pct):.0f},{sum(4 * x for x in pct[2:]):.0f}")

# ---- 4y: the trades of 4x, one by one, for the chart. The operator, 2026-12-02: "list some of the ticker from this
# study, I want to check with TV". The POPs as set, the entry as now; where each of four trails sells the rest (after the
# quarter at +10%), times on the --tz clock.
print(f"\n4y) 4x's trades one by one: the POPs as set, bought as now; where each trail sells; times in {args.tz}")
Y_SCHED = (("20% (as was)", [(10, 20)]), ("15%→20% at +30% (now)", [(10, 15), (30, 20)]),
           ("5%→20% at +20%", [(10, 5), (20, 20)]), ("10%→20% at +30%", [(10, 10), (30, 20)]))
seen_y = set()
for a in sorted(POOL, key=lambda a: a['ts']):
    key = (a['ticker'], a['day'])
    if key in seen_y or not rule_u(a):
        continue
    e = entry_v(a, 'now')
    if e is None:
        continue
    seen_y.add(key)
    j, E, same, inside = e
    day = datetime.datetime.fromtimestamp(a['rows'][a['i']][0], TZ)
    hi_k = max(range(j, len(a['rows'])), key=lambda k: a['rows'][k][2])
    print(f"  {day:%Y-%m-%d} {a['ticker']:<6} POP {clock(a, a['i'])} at {a['price']:.4g}; bought {E:.4g} at {clock(a, j)}; "
          f"the day's high after it {a['rows'][hi_k][2]:.4g} at {clock(a, hi_k)}")
    for name, steps in Y_SCHED:
        r = play_steps(a, j, E, same, steps, inside=inside)
        print(f"      {name:<24} out {clock(a, r['exit_k'])} at {r['exit_px']:.4g} ({r['how']}): {r['pct']:+.1f}%")

if args.rows:
    # ---- 5: the replica against the real alerts, the same days. The replica as the POP studies run
    # it: 1m candles from our snapshots, the POP of script v49 with the volume reading from the
    # day's volume. A real alert is matched to a replica POP of the same ticker within 3 minutes.
    import duckdb
    con = duckdb.connect()
    con.execute(f"create table raw as select * from read_csv_auto('{args.rows}', header=true)")
    con.execute("create table d as select unnest(?) as day", [DAYS])
    con.execute("""
    create table bars as
    with t as (select ticker, ts, try_cast(price as double) as price, try_cast(change_pct as double) as chg,
                      try_cast(volume as double) as volume, timezone('America/New_York', to_timestamp(ts)) as et from raw)
    select ticker, cast(et as date) as day, hour(et) * 60 + minute(et) as tmin, arg_min(price, ts) as o, max(price) as h,
           min(price) as l, arg_max(price, ts) as c, arg_max(chg, ts) as chg, arg_max(volume, ts) as vol
    from t where hour(et) * 60 + minute(et) between 240 and 1199 and cast(et as date) in (select day from d) group by all""")
    REPLICA = collections.defaultdict(list)       # (ticker, day) → [(minute, yellow)]
    SEEN = collections.defaultdict(set)           # (ticker, day) → minutes our bars have

    def do_run(ticker, day, run):
        n = len(run)
        bv = [0.0] * n
        for i in range(1, n):
            x, y = run[i][6], run[i - 1][6]
            bv[i] = max(0.0, x - y) if x is not None and y is not None else 0.0
        closes = [r[4] for r in run]
        basis = [None] * n
        s = 0.0
        for i, c in enumerate(closes):
            s += c
            if i >= 15:
                s -= closes[i - 15]
            if i >= 14:
                basis[i] = s / 15
        inrun = popped = False
        ran = 0.0
        for i in range(15, n):
            t, o, h, l, c, chg = run[i][:6]
            b, pb = basis[i], basis[i - 1]
            if inrun and c < b:
                inrun = False
            elif not inrun and c > b and closes[i - 1] <= pb:
                inrun, popped, ran = True, False, 0.0
            if not inrun:
                continue
            ran = max(ran, (h / b - 1) * 100)
            if popped or ran < 10:
                continue
            popped = True
            if chg is None or chg < 10:
                continue
            prev = bv[i - 22:i - 2] if i >= 23 else None
            m = sum(prev) / 20 if prev else None
            top3 = max(bv[i - 2:i + 1])
            rv = (top3 / m if m > 0 else (999.0 if top3 > 0 else None)) if m is not None else None
            REPLICA[(ticker, day)].append((t, rv is not None and rv >= 10))

    cur = con.execute("select ticker, day, tmin, o, h, l, c, chg, vol from bars order by ticker, day, tmin")
    key, run, prev_t = None, [], None
    for row in cur.fetchall():
        k = (row[0], row[1])
        SEEN[k].add(row[2])
        if k != key or (prev_t is not None and row[2] - prev_t > 3):
            if len(run) > 17:
                do_run(key[0], key[1], run)
            run = []
        key, prev_t = k, row[2]
        if row[6] is not None:
            run.append(row[2:])
    if len(run) > 17:
        do_run(key[0], key[1], run)

    minute = lambda a: (lambda et: et.hour * 60 + et.minute)(datetime.datetime.fromtimestamp(a['ts'] // 60 * 60 - 60, ET))
    print("\n5) The replica's POPs (our snapshot candles) against the real alerts, the same day(s)")
    for name, pool in (("yellow", yellow_all), ("gray", gray)):
        ours = [a for a in pool if minute(a) in SEEN[(a['ticker'], a['day'])]]
        hit_y = sum(1 for a in ours if any(abs(t - minute(a)) <= 3 and y for t, y in REPLICA[(a['ticker'], a['day'])]))
        hit_g = sum(1 for a in ours if not any(abs(t - minute(a)) <= 3 and y for t, y in REPLICA[(a['ticker'], a['day'])])
                    and any(abs(t - minute(a)) <= 3 for t, y in REPLICA[(a['ticker'], a['day'])]))
        print(f"   real {name} alerts: {len(pool)}; on a stock our bars had at that minute: {len(ours)}. Of those the replica has a yellow POP within 3 minutes "
              f"for {hit_y}, a gray one for {hit_g}, none for {len(ours) - hit_y - hit_g}.")
    rep_y = [(k, t) for k, pops in REPLICA.items() for t, y in pops if y]
    real_by = collections.defaultdict(list)
    for a in ALERTS:
        real_by[(a['ticker'], a['day'])].append((minute(a), a['weak']))
    ry = sum(1 for k, t in rep_y if any(abs(m - t) <= 3 and not w for m, w in real_by[k]))
    rg = sum(1 for k, t in rep_y if not any(abs(m - t) <= 3 and not w for m, w in real_by[k]) and any(abs(m - t) <= 3 for m, w in real_by[k]))
    print(f"   the replica's yellow POPs: {len(rep_y)}. A real yellow alert within 3 minutes for {ry}, a real gray one for {rg}, no real alert for {len(rep_y) - ry - rg}.")
