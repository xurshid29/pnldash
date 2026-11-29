"""A yellow POP bought on the next green candle and held while it stays over the Bollinger upper band (2026-11-29)

The operator, with five 1m charts (DCX, MNDR, WETO, RETO, UFG) that carry the upper line of a
Bollinger Band (20, SMA, close, 2): "what if we add a condition with BollingerBands' upper row
to our yellow POPs?
 1 - after the yellow pop candle, we watch maximum 2 candles;
 2 - for the enter: after the POP candle, if the first candle closes green, we enter there, or if
     it closes red, we watch the next one and if it closes green and above the bb upper row, we
     enter, otherwise just ignore the trade;
 3 - for the exit: if the red candle closes under bb upper row, or -10% from bb upper row (if red
     not closed yet and already -10% we close it)".

Data     as the other POP studies: Momentum rows → 1m bars from ~20-second snapshots, runs split
         where a name is off our screen for over 3 minutes; yellow POPs of script v49 priced
         --minprice and over on a stock up --gain % on the day.
Candles  the rule reads the colour of single candles and their close against a line that moves
         every minute, and our snapshot candles are not the chart's: their open is the minute's
         first ~20-second snapshot, not its first trade, and their close the last snapshot. So
         the rule is run twice. "snapshot": on our own candles, all days. "true": with --candles
         DIR, on Yahoo's 1m candles (extended hours included; they reach back 30 days) for the
         POPs our bars found from --candles-from on; the band is then the chart's own, carried
         over the days of a week. The same POPs are printed on both, side by side.
Band     the upper line of BB(20, 2) on 1m closes (TradingView's: the SMA plus two population
         standard deviations).
Candle   green = its close above its open (`--green prev`: above the close before it).
Entry    "band": at the close of the first candle after the POP candle when it is green; when it
         is not, at the close of the second when that one is green and closes above the upper
         line; otherwise no trade. "band, strict": the first candle must close above the line
         too. "stop": the automation's, a buy stop --off % above the alert good for --valid
         candles.
Exit     "band": out at the close of a red candle that closes under the upper line; or, inside a
         candle, when the price is 10% under the line as it stood at the last close (filled
         --slip % under that level, or at the open when the candle opens under it). "built": the
         automation's (stop −10% from the entry, half at +20%, the stop to the entry at +10%, the
         rest trailing 20%).
One a    one trade per ticker a day inside the hours: the first yellow POP there that gives an
ticker   entry.
Costs    "net" takes off IBKR's fixed commission on --amount dollars a trade. A buy or a sell at
         a candle's close is a market order: --cross % is taken off for each of them in the
         table that says so (the spread; nothing elsewhere).
Caution  names already on the Momentum screen only, and a POP needs 23 candles there first.

Run:  python pop_band_study.py rows.csv.gz [--candles DIR] [--list RETO,UFG]
"""
import argparse, datetime, duckdb, json, os, statistics, sys, time, urllib.error, urllib.request, zoneinfo

sys.dont_write_bytecode = True
ap = argparse.ArgumentParser()
ap.add_argument('rows')
ap.add_argument('--up', type=float, default=10.0)
ap.add_argument('--len', type=int, default=15)
ap.add_argument('--gain', type=float, default=10.0)
ap.add_argument('--volmin', type=float, default=10.0)
ap.add_argument('--minprice', type=float, default=0.5)
ap.add_argument('--off', type=float, default=5.0)
ap.add_argument('--valid', type=int, default=5)
ap.add_argument('--gap', type=float, default=1.0)
ap.add_argument('--bb', type=int, default=20, help='the band: candles')
ap.add_argument('--mult', type=float, default=2.0, help='the band: standard deviations')
ap.add_argument('--under', type=float, default=10.0, help='the exit inside a candle: this %% under the upper line')
ap.add_argument('--slip', type=float, default=1.0)
ap.add_argument('--amount', type=float, default=200.0)
ap.add_argument('--cross', type=float, default=0.5, help='the spread: %% taken off per market order in the table that says so')
ap.add_argument('--green', choices=['open', 'prev'], default='open')
ap.add_argument('--cut', default='2026-10-09')
ap.add_argument('--candles', default='', help="a folder for Yahoo's 1m candles (fetched once, one file per ticker-week): the rule on true candles")
ap.add_argument('--candles-from', default='2026-11-02', help='the Monday the true candles start at (Yahoo keeps 1m candles for 30 days)')
ap.add_argument('--list', default='', help='tickers whose yellow POPs are printed one by one')
ap.add_argument('--grid', action='store_true', help='with --candles: every combination of the settings, on two periods that do not overlap')
ap.add_argument('--grid-amount', type=float, default=400.0, help='dollars a trade for --grid and --plan')
ap.add_argument('--plan', action='store_true', help="with --candles: the operator's settings in their two ranges, dollars a day and over 30 days")
ap.add_argument('--backs', action='store_true', help="with --candles: the BACK after a yellow POP under the operator's settings, bought at the bounce's close or at the touch of the line")
ap.add_argument('--news', default='', help='the news export (export-news.sql, .csv or .csv.gz): adds the tables on news before the POP')
ap.add_argument('--trades', action='store_true', help='with --candles: every trade of the rule as set, with its times, to look up on a chart')
ap.add_argument('--tz', default='Asia/Tashkent', help='the clock of --trades')
args = ap.parse_args()
CUT = datetime.date.fromisoformat(args.cut)
MAX_GAP = 3
RV_MIN, RAN_MIN = 12000, 12
ET = zoneinfo.ZoneInfo('America/New_York')

con = duckdb.connect()
con.execute(f"create table raw as select * from read_csv_auto('{args.rows}', header=true)")
HAVE = {r[0] for r in con.execute("describe raw").fetchall()}
num = lambda col: f"try_cast({col} as double)" if col in HAVE else "cast(null as double)"
con.execute(f"""
create table bars as
with t as (
  select ticker, ts, try_cast(price as double) as price, try_cast(change_pct as double) as chg,
         try_cast(volume as double) as volume, timezone('America/New_York', to_timestamp(ts)) as et,
         {num('rel_vol_1min')} as rv1, {num('float_m')} as flt
  from raw)
select ticker, cast(et as date) as day, hour(et) * 60 + minute(et) as tmin,
       arg_min(price, ts) as o, max(price) as h, min(price) as l, arg_max(price, ts) as c,
       arg_max(chg, ts) as chg, arg_max(volume, ts) as vol, arg_max(rv1, ts) filter (where rv1 is not null) as rv1,
       arg_max(flt, ts) filter (where flt is not null) as flt
from t
where hour(et) * 60 + minute(et) between 240 and 1199 and isodow(et) < 6
group by all""")
DAYS = [r[0] for r in con.execute("select distinct day from bars order by 1").fetchall()]

POPS = []     # every yellow POP at or over the floor that has a band, in the order ticker, day, time

# The stored news (export-news.sql), by ticker: (published, source, impact, direction), oldest first.
NEWS = {}
if args.news:
    import csv, gzip
    opener = gzip.open if args.news.endswith('.gz') else open
    for r in csv.DictReader(opener(args.news, 'rt')):
        if r['pub_ts']:
            NEWS.setdefault(r['ticker'], []).append((int(r['pub_ts']), r['source'], float(r['impact_score']) if r['impact_score'] else None, r['direction']))
    for arts in NEWS.values():
        arts.sort(key=lambda a: a[0])
NEWS_BACK = 16 * 3600          # "today's news": since yesterday's close, as the Momentum grade reads it


def news_before(ticker, day, t):
    """What was published about the stock before the POP candle closed: minutes since the newest article of the
    last 16 hours (press and news feeds only: not filings, not halts), and the best impact that is not bearish."""
    if not args.news:
        return dict(news_age=None, impact=None, has_news=None)
    at = int(datetime.datetime.combine(day, datetime.time(t // 60, t % 60), ET).timestamp()) + 60
    arts = [a for a in NEWS.get(ticker, ()) if at - NEWS_BACK <= a[0] <= at and a[1] in ('finviz', 'yahoo', 'benzinga')]
    if not arts:
        return dict(news_age=None, impact=None, has_news=False)
    scored = [a[2] for a in arts if a[2] is not None and a[3] != 'bearish']
    return dict(news_age=(at - arts[-1][0]) / 60, impact=max(scored) if scored else None, has_news=True)


def upper_line(closes):
    up = [None] * len(closes)
    for i in range(args.bb - 1, len(closes)):
        w = closes[i - args.bb + 1:i + 1]
        up[i] = statistics.fmean(w) + args.mult * statistics.pstdev(w)
    return up


def mid_line(closes):
    """The band's middle line (its basis): the SMA of the same candles."""
    mid = [None] * len(closes)
    for i in range(args.bb - 1, len(closes)):
        mid[i] = statistics.fmean(closes[i - args.bb + 1:i + 1])
    return mid


def width_before(upper, mid, i, back=3):
    """How wide the band stood before the pop, in % of its middle line (upper to lower), `back` candles before the POP candle."""
    k = i - back
    if k < 0 or upper[k] is None or not mid[k]:
        return None
    return 200 * (upper[k] - mid[k]) / mid[k]


def do_run(ticker, day, run):
    n = len(run)
    if n < max(args.len, args.bb) + 3:
        return
    bv = [0.0] * n
    for i in range(1, n):
        a, b0 = run[i][6], run[i - 1][6]
        bv[i] = max(0.0, a - b0) if a is not None and b0 is not None else 0.0
    closes = [r[4] for r in run]
    basis = [None] * n
    s = 0.0
    for i, c in enumerate(closes):
        s += c
        if i >= args.len:
            s -= closes[i - args.len]
        if i >= args.len - 1:
            basis[i] = s / args.len
    upper, mid = upper_line(closes), mid_line(closes)
    inrun = popped = False
    ran = 0.0
    for i in range(args.len, n):
        t, o, h, l, c, chg = run[i][:6]
        b, pb = basis[i], basis[i - 1]
        if inrun and c < b:
            inrun = False
        elif not inrun and c > b and closes[i - 1] <= pb:
            inrun, popped, ran = True, False, 0.0
        if not inrun:
            continue
        ran = max(ran, (h / b - 1) * 100)
        if popped or ran < args.up:
            continue
        popped = True
        if chg is None or chg < args.gain or i + 2 >= n or upper[i] is None:
            continue
        prev = bv[i - 22:i - 2] if i >= 23 else None
        m = sum(prev) / 20 if prev else None
        top3 = max(bv[i - 2:i + 1])
        rv = (top3 / m if m > 0 else (999.0 if top3 > 0 else None)) if m is not None else None
        if rv is None or rv < args.volmin or c < args.minprice:
            continue
        POPS.append(dict(ticker=ticker, day=day, t=t, i=i, alert=c, ran=ran, rv1=run[i][7], flt=run[i][8], run=run, upper=upper,
                         mid=mid, bw=width_before(upper, mid, i), **news_before(ticker, day, t)))


cur = con.execute("select ticker, day, tmin, o, h, l, c, chg, vol, rv1, flt from bars order by ticker, day, tmin")
key, run, prev_t = None, [], None
while True:
    chunk = cur.fetchmany(200_000)
    if not chunk:
        break
    for row in chunk:
        k = (row[0], row[1])
        t = row[2]
        if k != key or (prev_t is not None and t - prev_t > MAX_GAP):
            if run:
                do_run(key[0], key[1], run)
            run = []
        key, prev_t = k, t
        if row[6] is not None:
            run.append(row[2:])
if run:
    do_run(key[0], key[1], run)


# ------------------------------------------------------------------ true candles (Yahoo 1m, one file per ticker-week)
def yahoo_week(tk, mon):
    """[[ts, o, h, l, c], …] of the week that starts on `mon`, extended hours included; [] when Yahoo has none."""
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
        return []          # not cached: asked again on the next run
    json.dump(bars, open(out, 'w'))
    time.sleep(0.3)
    return bars


def true_pops(pops):
    """The same POPs on Yahoo's candles: the POP candle found by its minute, the band the week's own."""
    os.makedirs(args.candles, exist_ok=True)
    start = datetime.date.fromisoformat(args.candles_from)
    out, missed, weeks = [], 0, {}
    for p in pops:
        if p['day'] < start:
            continue
        mon = p['day'] - datetime.timedelta(days=p['day'].weekday())
        if (p['ticker'], mon) not in weeks:
            raw = yahoo_week(p['ticker'], mon)
            rows = []
            for ts, o, h, l, c in raw:
                et = datetime.datetime.fromtimestamp(ts, ET)
                if 240 <= et.hour * 60 + et.minute <= 1199:
                    rows.append((et.hour * 60 + et.minute, o, h, l, c, et.date()))
            weeks[(p['ticker'], mon)] = (rows, upper_line([r[4] for r in rows]), mid_line([r[4] for r in rows]))
        rows, upper, mid = weeks[(p['ticker'], mon)]
        # The POP candle: the candle of the POP's own minute, or the last one up to 2 minutes before it.
        idx = [k for k, r in enumerate(rows) if r[5] == p['day'] and p['t'] - 2 <= r[0] <= p['t']]
        end = max((k for k, r in enumerate(rows) if r[5] == p['day']), default=-1)
        if not idx or upper[idx[-1]] is None or idx[-1] + 2 > end or abs(rows[idx[-1]][4] / p['alert'] - 1) > 0.10:
            missed += 1
            continue
        i = idx[-1]
        out.append(dict(p, i=i, alert=rows[i][4], run=rows[:end + 1], upper=upper[:end + 1], mid=mid[:end + 1],
                        bw=width_before(upper, mid, i), snapshot=p))
    return out, missed


# ------------------------------------------------------------------ entries
def green(run, k):
    return run[k][4] > (run[k][1] if args.green == 'open' else run[k - 1][4])


def enter_band(p, strict=False):
    """The operator's entry → (candle index, price, which candle: 1 or 2) or None."""
    run, up, i = p['run'], p['upper'], p['i']
    k1, k2 = i + 1, i + 2
    above = lambda k: up[k] is not None and run[k][4] > up[k]
    if green(run, k1) and (not strict or above(k1)):
        return k1, run[k1][4], 1
    if (strict or not green(run, k1)) and green(run, k2) and above(k2):
        return k2, run[k2][4], 2
    return None


def enter_stop(p, off=None):
    """The automation's entry (a buy stop `off` % above the alert, --off by default) → (candle index, price, that candle's close) or None."""
    run, i = p['run'], p['i']
    level = p['alert'] * (1 + (args.off if off is None else off) / 100)
    for k in range(i + 1, min(len(run), i + args.valid + 1)):
        ko, kh, kc = run[k][1], run[k][2], run[k][4]
        if kh >= level:
            px = max(level, ko)
            return (k, px, kc) if px <= level * (1 + args.gap / 100) else None
    return None


# ------------------------------------------------------------------ exits
def exit_band(p, j, E, filled_inside=False):
    """Out at the close of a red candle under the upper line, or inside a candle 10% under the line → (%, how, candles held)."""
    run, up = p['run'], p['upper']
    # Bought inside candle j (the buy stop): that candle's own close is asked too.
    if filled_inside and not green(run, j) and up[j] is not None and run[j][4] < up[j]:
        return (run[j][4] / E - 1) * 100, 'red under the line', 0
    for k in range(j + 1, len(run)):
        o, h, l, c = run[k][1:5]
        if up[k - 1] is not None:
            level = up[k - 1] * (1 - args.under / 100)
            if l <= level:
                return (min(level, o) * (1 - args.slip / 100) / E - 1) * 100, '10% under the line', k - j
        if not green(run, k) and up[k] is not None and c < up[k]:
            return (c / E - 1) * 100, 'red under the line', k - j
    return (run[-1][4] / E - 1) * 100, 'end', len(run) - 1 - j


# The candle that fills a buy stop (`inside`). The buy fills at the trigger while the candle is on
# its way up, so the candle's high comes at or after the fill: it counts for the take-profit, for
# the stop's move to the entry and for the trail. Its low may have come before the fill, so the
# low is not asked; the close is, against the stop as the high left it. (Until 2026-11-29 only
# the close was asked there. The operator found the gap on BBCI 11-27: bought at 2.856 in a
# candle that went on to 3.29, +15%, which the study then called a stop-out a minute later.)
# A candle that opens at or above the trigger is bought at its open: all of it is after the fill.
def built_trace(p, j, E, same, sl=10.0, half=20.0, lock=10.0, trail=20.0, inside=False, portion=0.5, seen=None):
    """The automation's exit (careful order) → dict(pct, how, held, sells, half_k, exit_k, exit_px).
    `portion` of the shares is sold at the take-profit (0.5 as built; 0 = none: the take-profit's level only starts the trail).
    `seen`: a price known to have traded after the fill inside candle j when the candle's high is not (a buy that fills
    on the way down: the candle's close)."""
    run = p['run']
    stop = E * (1 - sl / 100)
    hi, size, banked, sells, half_k = E, 1.0, 0.0, 0, None
    kind = lambda: 'stop' if stop < E * 0.9999 else ('stop at the entry' if stop <= E * 1.0001 else 'trailing stop')

    def moved(h, k):
        nonlocal hi, size, banked, sells, half_k, stop
        if half_k is None and h >= E * (1 + half / 100):
            banked, size, sells, half_k = portion * half, 1.0 - portion, (1 if portion > 0 else 0), k
        hi = max(hi, h)
        gained = (hi / E - 1) * 100
        if gained >= lock:
            stop = max(stop, E)
        if gained >= half:
            stop = max(stop, hi * (1 - trail / 100))

    start = j + 1
    if inside and run[j][1] >= E * 0.99999:
        start = j                                   # bought at the open: the whole candle is after the fill
    else:
        if inside:
            moved(run[j][2], j)
        elif seen is not None:
            moved(seen, j)
        if same <= stop:
            return dict(pct=banked + size * (stop * (1 - args.slip / 100) / E - 1) * 100, how=kind(), held=0, sells=sells + 1,
                        half_k=half_k, exit_k=j, exit_px=stop)
    for k in range(start, len(run)):
        o, h, l, c = run[k][1:5]
        if l <= stop:
            level = min(stop, o)
            return dict(pct=banked + size * (level * (1 - args.slip / 100) / E - 1) * 100, how=kind(), held=k - j, sells=sells + 1,
                        half_k=half_k, exit_k=k, exit_px=level)
        moved(h, k)
    return dict(pct=banked + size * (run[-1][4] / E - 1) * 100, how='held to the end of the day', held=len(run) - 1 - j, sells=sells + 1,
                half_k=half_k, exit_k=len(run) - 1, exit_px=run[-1][4])


def exit_bands(p, j, E, same, mode, sl=10.0, tp=10.0, portion=0.25, lock=10.0, trail=20.0, need=1):
    """The exit as set behind a buy stop, with the band deciding when what is left goes (the operator, 2026-11-29,
    on seven charts with the whole band drawn: "I'm sure BB can provide good enter and exit signal").
      'walk'   everything left is sold at the first close under the upper line after `need` closes above it since the
               buy: the price was walking up the band and has stepped back inside
      'basis'  once the take-profit has sold, what is left is sold at the first close under the band's middle line
      'walk+basis'  whichever comes first
    The stop −10%, its move to the entry and the 20% trail stay as they are underneath. → (%, how, candles held, sells)."""
    run, up, mid = p['run'], p['upper'], p['mid']
    stop = E * (1 - sl / 100)
    hi, size, banked, sells, sold, above = E, 1.0, 0.0, 0, False, 0

    def moved(h):
        nonlocal hi, size, banked, sells, sold, stop
        if not sold and h >= E * (1 + tp / 100):
            banked, size, sells, sold = portion * tp, 1.0 - portion, 1, True
        hi = max(hi, h)
        gained = (hi / E - 1) * 100
        if gained >= lock:
            stop = max(stop, E)
        if gained >= tp:
            stop = max(stop, hi * (1 - trail / 100))

    def at_close(k):
        """The candle's close against the band → True when what is left is sold at it."""
        nonlocal above
        c = run[k][4]
        if up[k] is not None and c > up[k]:
            above += 1
            return False
        if 'walk' in mode and above >= need and up[k] is not None and c < up[k]:
            return True
        return 'basis' in mode and sold and mid[k] is not None and c < mid[k]

    start = j + 1
    if run[j][1] >= E * 0.99999:
        start = j
    else:
        moved(run[j][2])
        if same <= stop:
            return banked + size * (stop * (1 - args.slip / 100) / E - 1) * 100, ('stop' if stop < E * 0.9999 else 'moved stop'), 0, sells + 1
        if at_close(j):
            return banked + size * (same / E - 1) * 100, 'band', 0, sells + 1
    for k in range(start, len(run)):
        o, h, l, c = run[k][1:5]
        if l <= stop:
            return banked + size * (min(stop, o) * (1 - args.slip / 100) / E - 1) * 100, ('stop' if stop < E * 0.9999 else 'moved stop'), k - j, sells + 1
        moved(h)
        if at_close(k):
            return banked + size * (c / E - 1) * 100, 'band', k - j, sells + 1
    return banked + size * (run[-1][4] / E - 1) * 100, 'end', len(run) - 1 - j, sells + 1


def exit_built(p, j, E, same, sl=10.0, half=20.0, lock=10.0, trail=20.0, inside=False):
    """The automation's exit → (%, how, candles held, sell orders). `how`: 'stop' (the first one), 'moved stop', 'end'."""
    t = built_trace(p, j, E, same, sl, half, lock, trail, inside)
    how = 'stop' if t['how'] == 'stop' else ('end' if t['how'].startswith('held') else 'moved stop')
    return t['pct'], how, t['held'], t['sells']


def exit_plain(p, j, E, same, tp=20.0, sl=10.0, inside=False):
    """A take-profit for all the shares and a stop, whichever comes first → (%, how, candles held)."""
    run = p['run']
    stop, target = E * (1 - sl / 100), E * (1 + tp / 100)
    start = j + 1
    if inside and run[j][1] >= E * 0.99999:
        start = j
    else:
        if inside and run[j][2] >= target:          # the fill candle's high: after the fill, so the target is taken first
            return tp, 'tp', 0
        if same <= stop:
            return -sl - args.slip, 'sl', 0
    for k in range(start, len(run)):
        o, h, l, c = run[k][1:5]
        if l <= stop:
            return (min(stop, o) * (1 - args.slip / 100) / E - 1) * 100, 'sl', k - j
        if h >= target:
            return tp, 'tp', k - j
    return (run[-1][4] / E - 1) * 100, 'end', len(run) - 1 - j


def trace_built(p, j, E, same, sl=10.0, half=10.0, lock=10.0, trail=20.0):
    """The exit as set behind a buy stop, keeping where things happened (the half's candle; the end's candle, level and kind)."""
    return built_trace(p, j, E, same, sl, half, lock, trail, inside=True)


def commission_pct(E, sells):
    one = lambda value: min(max(1.0, 0.005 * value / E), 0.01 * value) if value > 0 else 0.0
    return 100 * (one(args.amount) + sells * one(args.amount / max(1, sells))) / args.amount


ASKED, NOW = 'band entry, band exit (as asked)', "buy stop +5%, the automation's exit (now)"
RULES = {
    # name: (entry, exit)
    ASKED: ('band', 'band'),
    'band entry strict, band exit': ('strict', 'band'),
    "band entry, the automation's exit": ('band', 'built'),
    'buy stop +5%, band exit': ('stop', 'band'),
    NOW: ('stop', 'built'),
}


def trade(p, entry, exit_):
    """One POP under one rule → a result dict, or None when the rule gives no entry."""
    legs = None                                  # the sells of a built exit: (fraction of the shares, takes liquidity)
    if isinstance(entry, tuple):                 # ('stop', the buy stop's % above the alert)
        e = enter_stop(p, off=entry[1])
        if e is None:
            return None
        j, E, same = e
        market_in, entry = 0, 'stop'
    elif entry == 'stop':
        e = enter_stop(p)
        if e is None:
            return None
        j, E, same = e
        market_in = 0
    else:
        e = enter_band(p, strict=entry == 'strict')
        if e is None:
            return None
        j, E, _ = e
        same = E
        market_in = 1
    if exit_ == 'band':
        pct, how, held = exit_band(p, j, E, filled_inside=entry == 'stop')
        sells, market_out = 1, 1 if how != '10% under the line' else 0
    elif isinstance(exit_, tuple) and exit_[0] == 'plain':      # ('plain', take-profit %[, stop %]): all the shares at one target
        pct, how, held = exit_plain(p, j, E, same, tp=exit_[1], sl=exit_[2] if len(exit_) > 2 else 10.0, inside=entry == 'stop')
        sells, market_out = 1, 0
    elif isinstance(exit_, tuple) and exit_[0] == 'bands':      # ('bands', mode, closes above the line a walk needs)
        pct, how, held, sells = exit_bands(p, j, E, same, exit_[1], need=exit_[2] if len(exit_) > 2 else 1)
        market_out = 1 if how == 'band' else 0
    elif isinstance(exit_, tuple):     # ('built', the take-profit %, the stop to the entry at %[, the stop %[, the portion sold[, the trail %]]])
        portion = exit_[4] if len(exit_) > 4 else 0.5
        tr_ = built_trace(p, j, E, same, half=exit_[1], lock=exit_[2], sl=exit_[3] if len(exit_) > 3 else 10.0,
                          trail=exit_[5] if len(exit_) > 5 else 20.0, inside=entry == 'stop', portion=portion)
        pct, held, sells = tr_['pct'], tr_['held'], tr_['sells']
        how = 'stop' if tr_['how'] == 'stop' else ('end' if tr_['how'].startswith('held') else 'moved stop')
        market_out = 0
        legs = ([(portion, False)] if tr_['half_k'] is not None and portion > 0 else []) + [(1.0 - portion if tr_['half_k'] is not None else 1.0, True)]
    else:
        pct, how, held, sells = exit_built(p, j, E, same, inside=entry == 'stop')
        market_out = 0
    return dict(ticker=p['ticker'], day=p['day'], t=p['t'], E=E, pct=pct, how=how, held=held, legs=legs,
                net=pct - commission_pct(E, sells), crossed=pct - args.cross * (market_in + market_out), p=p)


def trades_of(pops, rule, lo=240, hi=1200, want=lambda p: True):
    entry, exit_ = RULES[rule] if isinstance(rule, str) else rule
    seen, out = set(), []
    for p in pops:
        if not lo <= p['t'] < hi or not want(p):
            continue
        k = (p['ticker'], p['day'])
        if k in seen:
            continue
        tr = trade(p, entry, exit_)
        if tr is not None:
            seen.add(k)
            out.append(tr)
    return out


HEAD = (f"{'n':>4} {'a day':>5} {'win':>5} {'avg':>8} {'median':>7} {'net':>8} {'no best1':>9} {'no best3':>9} {'min':>4} | "
        f"{'first half':>18} {'second half':>18}")
both = lambda p: p['ran'] >= RAN_MIN and p['rv1'] is not None and p['rv1'] >= RV_MIN


def line(label, trs, n_days, cut):
    if not trs:
        return f"  {label:<44}{0:>4}"
    pct = sorted((t['pct'] for t in trs), reverse=True)
    f = lambda part: f"{statistics.fmean(t['pct'] for t in part):>+7.2f}% ({len(part):>3})" if part else f"{'—':>14}"
    a, b = [t for t in trs if t['day'] < cut], [t for t in trs if t['day'] >= cut]
    return (f"  {label:<44}{len(trs):>4} {len(trs) / n_days:>5.1f} {100 * sum(x > 0 for x in pct) / len(pct):>4.0f}% {statistics.fmean(pct):>+7.2f}% "
            f"{statistics.median(pct):>+6.1f}% {statistics.fmean(t['net'] for t in trs):>+7.2f}% "
            f"{(statistics.fmean(pct[1:]) if len(pct) > 1 else float('nan')):>+8.2f}% {(statistics.fmean(pct[3:]) if len(pct) > 3 else float('nan')):>+8.2f}% "
            f"{statistics.median(t['held'] for t in trs):>4.0f} | {f(a):>18} {f(b):>18}")


def report(pops, n_days, cut, full=True):
    # ---- 0: what the two candles do
    ents = [(p, enter_band(p)) for p in pops]
    c1 = sum(1 for _, e in ents if e and e[2] == 1)
    c2 = sum(1 for _, e in ents if e and e[2] == 2)
    c1_above = sum(1 for p, e in ents if e and e[2] == 1 and p['upper'][e[0]] is not None and p['run'][e[0]][4] > p['upper'][e[0]])
    pop_above = sum(1 for p in pops if p['alert'] > p['upper'][p['i']])
    filled = sum(1 for p in pops if enter_stop(p))
    print(f"\n0) The two candles after a yellow POP ({len(pops)} POPs; the POP candle itself closes above the upper line on {100 * pop_above / len(pops):.0f}%)")
    print(f"   the first is green: {c1} ({100 * c1 / len(pops):.0f}%; {c1_above} of them close above the line) → bought at its close")
    print(f"   the first is not, the second is green and above the line: {c2} ({100 * c2 / len(pops):.0f}%) → bought at its close")
    print(f"   neither: {len(pops) - c1 - c2} ({100 * (len(pops) - c1 - c2) / len(pops):.0f}%) → no trade")
    print(f"   (the buy stop +{args.off:g}% fills on {filled} of the same POPs, {100 * filled / len(pops):.0f}%)")
    for title, lo, hi, want in (("1) All day, every yellow POP", 240, 1200, lambda p: True),
                                ("2) 09:30–11:00 New York, every yellow POP", 570, 660, lambda p: True),
                                (f"3) All day, with the two conditions (the pop {RAN_MIN}%+ above its basis, RVol 1m {RV_MIN:,}%+)", 240, 1200, both),
                                ("4) 09:30–11:00 New York, with the two conditions", 570, 660, both)):
        print(f"\n{title}")
        print(f"  {'':<44}{HEAD}")
        for rule in RULES:
            print(line(rule, trades_of(pops, rule, lo, hi, want), n_days, cut))
    # ---- 5: how the band exit ends
    print("\n5) How the trades of the rule as asked end, and what they make (all day, every yellow POP)")
    asked = trades_of(pops, ASKED)
    for how in ('red under the line', '10% under the line', 'end'):
        part = [t for t in asked if t['how'] == how]
        if part:
            print(f"   {how:<22}{len(part):>4} ({100 * len(part) / len(asked):>3.0f}%)  avg {statistics.fmean(t['pct'] for t in part):>+7.2f}%  "
                  f"median {statistics.median(t['pct'] for t in part):>+6.1f}%  median minutes held {statistics.median(t['held'] for t in part):.0f}")
    EDGES = [-1e9, -10, -5, -2, 0, 2, 5, 10, 20, 50, 1e9]
    print("   result of a trade:   " + '  '.join(
        f"{('under ' + format(hi_, 'g') + '%') if lo == -1e9 else (format(lo, 'g') + '%+' if hi_ == 1e9 else f'{lo:g}..{hi_:g}%')}: {sum(1 for t in asked if lo <= t['pct'] < hi_)}"
        for lo, hi_ in zip(EDGES, EDGES[1:])))
    held = sorted(t['held'] for t in asked)
    if held:
        print("   minutes held:        " + '  '.join(f"{name}: {sum(1 for x in held if lo <= x < hi_)}" for name, lo, hi_ in
                                                     (("1", 0, 2), ("2–3", 2, 4), ("4–5", 4, 6), ("6–10", 6, 11), ("11–30", 11, 31), ("over 30", 31, 10**9))))
    # ---- 6: the spread
    print(f"\n6) With the spread: {args.cross:g}% off for every buy or sell made at a candle's close (a market order); all day, every yellow POP")
    print(f"  {'':<44}{'n':>4} {'avg':>8} {'with the spread':>16} {'and commission':>15}")
    for rule in RULES:
        trs = trades_of(pops, rule)
        if trs:
            fee = statistics.fmean(t['pct'] - t['net'] for t in trs)
            print(f"  {rule:<44}{len(trs):>4} {statistics.fmean(t['pct'] for t in trs):>+7.2f}% {statistics.fmean(t['crossed'] for t in trs):>+15.2f}% "
                  f"{statistics.fmean(t['crossed'] for t in trs) - fee:>+14.2f}%")
    # ---- 9: the operator's next question (2026-11-29): "if we keep waiting buy +5% + current exit
    # and lower TP percentage? 10% maybe, or 15%". The take-profit of the exit as built sells half;
    # the same targets for all the shares stand beside it, and the band exit for the comparison.
    print("\n9) The waiting buy with a lower take-profit (all day, every yellow POP). With costs = commission, and the spread where the exit is a market order.")
    print(f"  {'':<52}{'n':>4} {'win':>5} {'avg':>8} {'median':>7} {'no best1':>9} {'no best3':>9} {'costs':>8} {'min':>4} | {'first half':>16} {'second half':>16}")
    TPS = [(f"as built, half at +{x}%, the rest trailing 20%{' (now)' if x == 20 else ''}", ('stop', ('built', float(x), 10.0))) for x in (10, 15, 20, 30)]
    TPS += [("half at +10%, the stop to the entry at +5%", ('stop', ('built', 10.0, 5.0)))]
    TPS += [(f"all the shares at +{x}%, stop −10%", ('stop', ('plain', float(x)))) for x in (5, 10, 15, 20)]
    TPS += [("the band exit", ('stop', 'band'))]
    for label, spec in TPS:
        trs = trades_of(pops, spec)
        if not trs:
            continue
        pct = sorted((t['pct'] for t in trs), reverse=True)
        fee = statistics.fmean(t['pct'] - t['net'] for t in trs)
        g = lambda part: f"{statistics.fmean(t['pct'] for t in part):>+7.2f}% ({len(part):>3})" if part else f"{'—':>14}"
        a, b = [t for t in trs if t['day'] < cut], [t for t in trs if t['day'] >= cut]
        print(f"  {label:<52}{len(trs):>4} {100 * sum(x > 0 for x in pct) / len(pct):>4.0f}% {statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% "
              f"{(statistics.fmean(pct[1:]) if len(pct) > 1 else float('nan')):>+8.2f}% {(statistics.fmean(pct[3:]) if len(pct) > 3 else float('nan')):>+8.2f}% "
              f"{statistics.fmean(t['crossed'] for t in trs) - fee:>+7.2f}% {statistics.median(t['held'] for t in trs):>4.0f} | {g(a):>16} {g(b):>16}")
    # ---- 10: "what if we do stop 5%, not 10%?" (the operator, after setting the half's take-profit
    # to +10%). The waiting buy fills 5% above the alert, so a stop 5% under the fill stands at the
    # alert's own price: the stock has only to come back to where the POP fired. On the candle
    # that fills the buy the order of its high and low is not known; only its close is asked
    # there, which flatters a tight stop a little.
    print("\n10) The stop behind the waiting buy: the exit as set on 2026-11-29 (half at +10%, the stop to the entry at +10%, the rest trailing 20%)")
    print(f"  {'':<52}{'n':>4} {'win':>5} {'avg':>8} {'median':>7} {'no best1':>9} {'no best3':>9} {'costs':>8} {'stopped':>8} {'min':>4} | {'first half':>16} {'second half':>16}")
    STOPS = [(f"stop −{x:g}%{' (now)' if x == 10 else ''}", ('stop', ('built', 10.0, 10.0, float(x)))) for x in (3, 5, 7.5, 10, 15)]
    STOPS += [(f"stop −{x:g}%, half at +20% (before today)", ('stop', ('built', 20.0, 10.0, float(x)))) for x in (5, 10)]
    for label, spec in STOPS:
        trs = trades_of(pops, spec)
        if not trs:
            continue
        pct = sorted((t['pct'] for t in trs), reverse=True)
        fee = statistics.fmean(t['pct'] - t['net'] for t in trs)
        g = lambda part: f"{statistics.fmean(t['pct'] for t in part):>+7.2f}% ({len(part):>3})" if part else f"{'—':>14}"
        a, b = [t for t in trs if t['day'] < cut], [t for t in trs if t['day'] >= cut]
        print(f"  {label:<52}{len(trs):>4} {100 * sum(x > 0 for x in pct) / len(pct):>4.0f}% {statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% "
              f"{(statistics.fmean(pct[1:]) if len(pct) > 1 else float('nan')):>+8.2f}% {(statistics.fmean(pct[3:]) if len(pct) > 3 else float('nan')):>+8.2f}% "
              f"{statistics.fmean(t['crossed'] for t in trs) - fee:>+7.2f}% {100 * sum(t['how'] == 'stop' for t in trs) / len(trs):>7.0f}% "
              f"{statistics.median(t['held'] for t in trs):>4.0f} | {g(a):>16} {g(b):>16}")
    # Of the trades the 10% stop lets live, how many a 5% stop would have cut, and what they went on to make.
    wide, tight = trades_of(pops, ('stop', ('built', 10.0, 10.0, 10.0))), trades_of(pops, ('stop', ('built', 10.0, 10.0, 5.0)))
    by_key = {(t['ticker'], t['day'], t['t']): t for t in tight}
    cut_short = [(w, by_key[(w['ticker'], w['day'], w['t'])]) for w in wide
                 if (w['ticker'], w['day'], w['t']) in by_key and by_key[(w['ticker'], w['day'], w['t'])]['how'] == 'stop' and w['how'] != 'stop']
    saved = [(w, by_key[(w['ticker'], w['day'], w['t'])]) for w in wide
             if (w['ticker'], w['day'], w['t']) in by_key and by_key[(w['ticker'], w['day'], w['t'])]['how'] == 'stop' and w['how'] == 'stop']
    if cut_short or saved:
        print(f"   The 5% stop against the 10% one, trade by trade: {len(saved)} trades are stopped by both (the 5% stop loses about 5 points less on each); "
              f"{len(cut_short)} are stopped by the 5% stop only"
              + (f", and with the 10% stop those went on to {statistics.fmean(w['pct'] for w, _ in cut_short):+.1f}% on average "
                 f"({sum(1 for w, _ in cut_short if w['pct'] > 0)} of them ended in profit)." if cut_short else "."))
    # ---- 11: "what if +15% and -15%?" (the operator, next). The half's take-profit against the
    # stop, the rest of the exit as built (the stop to the entry at +10%, the other half trailing
    # 20%); and the same pair for all the shares, with nothing trailing.
    print("\n11) The take-profit and the stop together (the stop to the entry at +10%, the other half trailing 20%)")
    print(f"  {'':<52}{'n':>4} {'win':>5} {'avg':>8} {'median':>7} {'no best1':>9} {'no best3':>9} {'costs':>8} {'stopped':>8} {'min':>4} | {'first half':>16} {'second half':>16}")
    GRID = [(f"half at +{tp}%, stop −{sl}%{' (set)' if (tp, sl) == (10, 10) else ''}", ('stop', ('built', float(tp), 10.0, float(sl))))
            for sl in (10, 15) for tp in (10, 15, 20)]
    GRID += [(f"all the shares at +{tp}%, stop −{sl}%", ('stop', ('plain', float(tp), float(sl)))) for tp, sl in ((15, 15), (10, 10), (15, 10))]
    for label, spec in GRID:
        trs = trades_of(pops, spec)
        if not trs:
            continue
        pct = sorted((t['pct'] for t in trs), reverse=True)
        fee = statistics.fmean(t['pct'] - t['net'] for t in trs)
        g = lambda part: f"{statistics.fmean(t['pct'] for t in part):>+7.2f}% ({len(part):>3})" if part else f"{'—':>14}"
        a, b = [t for t in trs if t['day'] < cut], [t for t in trs if t['day'] >= cut]
        print(f"  {label:<52}{len(trs):>4} {100 * sum(x > 0 for x in pct) / len(pct):>4.0f}% {statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% "
              f"{(statistics.fmean(pct[1:]) if len(pct) > 1 else float('nan')):>+8.2f}% {(statistics.fmean(pct[3:]) if len(pct) > 3 else float('nan')):>+8.2f}% "
              f"{statistics.fmean(t['crossed'] for t in trs) - fee:>+7.2f}% {100 * sum(t['how'] in ('stop', 'sl') for t in trs) / len(trs):>7.0f}% "
              f"{statistics.median(t['held'] for t in trs):>4.0f} | {g(a):>16} {g(b):>16}")
    # ---- 12: "what if we raise our 5%, maybe to 7%-8%?" (the operator). The buy stop further above
    # the alert, the exit as set. A higher trigger is reached by fewer POPs; the stop and the
    # take-profit are counted from the fill, so they move up with it.
    print("\n12) The waiting buy further above the alert (the exit as set: half at +10%, stop −10% and to the entry at +10%, the rest trailing 20%)")
    print(f"  {'':<28}{'POPs':>5} {'filled':>7} | {'n':>4} {'win':>5} {'avg':>8} {'median':>7} {'no best1':>9} {'no best3':>9} {'costs':>8} {'stopped':>8} | {'first half':>16} {'second half':>16} | {'per POP':>8}")
    for off in (3, 5, 6, 7, 8, 10, 12):
        spec = (('stop', float(off)), ('built', 10.0, 10.0, 10.0))
        fills = sum(1 for p in pops if enter_stop(p, off=off))
        trs = trades_of(pops, spec)
        if not trs:
            continue
        pct = sorted((t['pct'] for t in trs), reverse=True)
        fee = statistics.fmean(t['pct'] - t['net'] for t in trs)
        g = lambda part: f"{statistics.fmean(t['pct'] for t in part):>+7.2f}% ({len(part):>3})" if part else f"{'—':>14}"
        a, b = [t for t in trs if t['day'] < cut], [t for t in trs if t['day'] >= cut]
        # What a POP is worth on average, the ones that never fill counting as nothing: the number to compare offsets on.
        per_pop = sum(pct) / len({(p['ticker'], p['day']) for p in pops})
        print(f"  {'buy stop +' + format(off, 'g') + '%' + (' (now)' if off == 5 else ''):<28}{len(pops):>5} {100 * fills / len(pops):>6.0f}% | "
              f"{len(trs):>4} {100 * sum(x > 0 for x in pct) / len(pct):>4.0f}% {statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% "
              f"{(statistics.fmean(pct[1:]) if len(pct) > 1 else float('nan')):>+8.2f}% {(statistics.fmean(pct[3:]) if len(pct) > 3 else float('nan')):>+8.2f}% "
              f"{statistics.fmean(t['crossed'] for t in trs) - fee:>+7.2f}% {100 * sum(t['how'] == 'stop' for t in trs) / len(trs):>7.0f}% | {g(a):>16} {g(b):>16} | {per_pop:>+7.2f}%")
    # ---- 13: the operator's next rule (2026-11-29): "+7% enter, 15% TP, and -10% STP … too often
    # price is going up to 6-9% and drops down to our STP leaving us with -10% loss, I think -10%
    # STP should be applied only if price couldn't reach 5%, and between 6 and 9% we should be
    # closed on 0%". That is the stop's move to the entry (auto.stopToEntryAtPct) at +5% in place
    # of +10%. Here against the gain that moves it, for two take-profits; the other half trails 20%.
    print("\n13) The buy stop +7%, the stop −10% taken to the entry once the trade has gained so much (the half's take-profit, the rest trailing 20%)")
    print(f"  {'':<52}{'n':>4} {'win':>5} {'avg':>8} {'median':>7} {'no best1':>9} {'no best3':>9} {'costs':>8} | {'−10% stop':>9} {'out at 0':>9} {'half sold':>10} | {'first half':>16} {'second half':>16}")
    RULES13 = [("as set: buy +5%, half at +10%, to the entry at +10%", (('stop', 5.0), ('built', 10.0, 10.0, 10.0)))]
    for half in (15, 10):
        for lock in (3, 5, 6, 7.5, 10, 15):
            if lock > half:
                continue
            RULES13.append((f"buy +7%, half at +{half}%, to the entry at +{lock:g}%", (('stop', 7.0), ('built', float(half), float(lock), 10.0))))
    RULES13 += [("buy +7%, all the shares at +15%, to the entry at +5%", None)]
    for label, spec in RULES13:
        if spec is None:
            continue
        trs = trades_of(pops, spec)
        if not trs:
            continue
        pct = sorted((t['pct'] for t in trs), reverse=True)
        fee = statistics.fmean(t['pct'] - t['net'] for t in trs)
        g = lambda part: f"{statistics.fmean(t['pct'] for t in part):>+7.2f}% ({len(part):>3})" if part else f"{'—':>14}"
        a, b = [t for t in trs if t['day'] < cut], [t for t in trs if t['day'] >= cut]
        full_stop = sum(t['how'] == 'stop' for t in trs)
        flat = sum(t['how'] == 'moved stop' and t['pct'] <= 0.01 for t in trs)
        sold = sum(t['pct'] > 0.01 and t['how'] != 'end' or (t['how'] == 'end' and t['pct'] >= 5) for t in trs)
        print(f"  {label:<52}{len(trs):>4} {100 * sum(x > 0 for x in pct) / len(pct):>4.0f}% {statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% "
              f"{(statistics.fmean(pct[1:]) if len(pct) > 1 else float('nan')):>+8.2f}% {(statistics.fmean(pct[3:]) if len(pct) > 3 else float('nan')):>+8.2f}% "
              f"{statistics.fmean(t['crossed'] for t in trs) - fee:>+7.2f}% | {100 * full_stop / len(trs):>8.0f}% {100 * flat / len(trs):>8.0f}% {100 * sold / len(trs):>9.0f}% | {g(a):>16} {g(b):>16}")
    # ---- 14: the rule as set (buy stop +7%, half at +10%, the stop to the entry at +10%, the rest
    # trailing 20%) by the hour of the alert, the after-hours session cut finer: the operator asked
    # about ranges there (16:00–17:00 and 18:00–18:30 New York; 02:00–03:00 and 04:00–04:30 theirs).
    print("\n14) The rule as set (buy stop +7%, half at +10%, to the entry at +10%, the rest trailing 20%) by the hour of the alert (New York)")
    print(f"  {'':<16}{'POPs':>5} | {'n':>4} {'win':>5} {'avg':>8} {'median':>7} {'no best1':>9} {'−10% stop':>10} | {'first half':>16} {'second half':>16}")
    SET = (('stop', 7.0), ('built', 10.0, 10.0, 10.0))
    # The opening minutes apart (the operator, 2026-11-29: "too often price jumps up when market
    # opens at 19:30 and drop hard after 2-5 minutes"; 19:30 theirs is 09:30 New York).
    for name, lo, hi in (("04:00–05:00", 240, 300), ("05:00–07:00", 300, 420), ("07:00–09:30", 420, 570),
                         ("  07:00–08:00", 420, 480), ("  08:00–08:30", 480, 510), ("  08:30–09:30", 510, 570), ("  08:00–09:30", 480, 570),
                         ("09:30–11:00", 570, 660),
                         ("  09:30–09:33", 570, 573), ("  09:33–09:36", 573, 576), ("  09:36–09:40", 576, 580), ("  09:40–09:50", 580, 590),
                         ("  09:50–11:00", 590, 660), ("  09:30–09:35", 570, 575), ("  09:35–11:00", 575, 660), ("  09:40–11:00", 580, 660),
                         ("11:00–16:00", 660, 960), ("16:00–17:00", 960, 1020), ("17:00–18:00", 1020, 1080), ("18:00–18:30", 1080, 1110),
                         ("18:30–20:00", 1110, 1200), ("16:00–20:00", 960, 1200)):
        n_pops = sum(1 for p in pops if lo <= p['t'] < hi)
        trs = trades_of(pops, SET, lo, hi)
        if not trs:
            print(f"  {name:<16}{n_pops:>5} | {0:>4}")
            continue
        pct = sorted((t['pct'] for t in trs), reverse=True)
        g = lambda part: f"{statistics.fmean(t['pct'] for t in part):>+7.2f}% ({len(part):>3})" if part else f"{'—':>14}"
        a, b = [t for t in trs if t['day'] < cut], [t for t in trs if t['day'] >= cut]
        print(f"  {name:<16}{n_pops:>5} | {len(trs):>4} {100 * sum(x > 0 for x in pct) / len(pct):>4.0f}% {statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% "
              f"{(statistics.fmean(pct[1:]) if len(pct) > 1 else float('nan')):>+8.2f}% {100 * sum(t['how'] == 'stop' for t in trs) / len(trs):>9.0f}% | {g(a):>16} {g(b):>16}")
    # ---- 18–19: the band again (the operator, 2026-11-29, on seven charts with the whole band drawn: "I'm sure BB
    # can provide good enter and exit signal"). What those charts show three times over: the POP candle closes over
    # the upper line; the trades that pay then walk up that line, close after close, and the walk ends with the first
    # close back inside; after it the price goes to the middle line, and a close under the middle line is the end.
    # And the cleanest ones come out of a band that was narrow and flat.
    SETQ = (('stop', 7.0), ('built', 10.0, 10.0, 10.0, 0.25, 20.0))

    def band_line(label, trs):
        if not trs:
            return f"    {label:<58}{0:>4}"
        pct = sorted((t['pct'] for t in trs), reverse=True)
        g = lambda part: f"{statistics.fmean(t['pct'] for t in part):>+7.2f}% ({len(part):>3})" if part else f"{'—':>14}"
        a, b = [t for t in trs if t['day'] < cut], [t for t in trs if t['day'] >= cut]
        return (f"    {label:<58}{len(trs):>4} {100 * sum(x > 0 for x in pct) / len(pct):>4.0f}% {statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% "
                f"{(statistics.fmean(pct[1:]) if len(pct) > 1 else float('nan')):>+8.2f}% {(statistics.fmean(pct[3:]) if len(pct) > 3 else float('nan')):>+8.2f}% "
                f"{statistics.median(t['held'] for t in trs):>4.0f} | {g(a):>16} {g(b):>16}")

    print("\n18) The band as the way out of what is left after the take-profit (buy stop +7%, a quarter at +10%, stop −10% and to the entry at +10%)")
    BANDS = [("as set: what is left trails 20%", SETQ),
             ("…left at the first close back under the upper line", (('stop', 7.0), ('bands', 'walk', 1))),
             ("…the same, after two closes above the line", (('stop', 7.0), ('bands', 'walk', 2))),
             ("…left at a close under the middle line", (('stop', 7.0), ('bands', 'basis'))),
             ("…under the upper line after a walk, or the middle line", (('stop', 7.0), ('bands', 'walk+basis', 1))),
             ("the first band rule: all out at a red close under the line", (('stop', 7.0), 'band'))]
    for title, want in (("every yellow POP", lambda p: True), ("both conditions", both)):
        print(f"  {title}")
        print(f"    {'':<58}{'n':>4} {'win':>5} {'avg':>8} {'median':>7} {'no best1':>9} {'no best3':>9} {'min':>4} | {'first half':>16} {'second half':>16}")
        for label, spec in BANDS:
            print(band_line(label, trades_of(pops, spec, want=want)))

    print("\n19) The band before the pop: how wide it stood three candles before the POP candle, upper line to lower, in % of its middle (the rule as set)")
    widths = sorted(p['bw'] for p in pops if p['bw'] is not None)
    if len(widths) >= 9:
        c1, c2 = widths[len(widths) // 3], widths[2 * len(widths) // 3]
        print(f"    (a third of the POPs each: under {c1:.1f}%, {c1:.1f}% to {c2:.1f}%, over {c2:.1f}%)")
        print(f"    {'':<58}{'n':>4} {'win':>5} {'avg':>8} {'median':>7} {'no best1':>9} {'no best3':>9} {'min':>4} | {'first half':>16} {'second half':>16}")
        for title, want in (("every yellow POP", lambda p: True), ("both conditions", both)):
            for label, pick in ((f"narrow (under {c1:.1f}%)", lambda p: p['bw'] is not None and p['bw'] < c1),
                                (f"middle", lambda p: p['bw'] is not None and c1 <= p['bw'] < c2),
                                (f"wide (over {c2:.1f}%)", lambda p: p['bw'] is not None and p['bw'] >= c2)):
                print(band_line(f"{title}, {label}", trades_of(pops, SETQ, want=lambda p: want(p) and pick(p))))
        # The POP candle against the line: does a POP that closes over the upper line do better than one that does not?
        for label, pick in (("the POP candle closes over the upper line", lambda p: p['alert'] > p['upper'][p['i']]),
                            ("…at or under it", lambda p: p['alert'] <= p['upper'][p['i']])):
            print(band_line(f"every yellow POP, {label}", trades_of(pops, SETQ, want=pick)))

    # ---- 15–17: "how to increase average?" (the operator, 2026-11-29) — the three ways there are:
    # pick the POPs better, keep more of a runner, pay less a trade. The rule as set throughout.
    def cut_line(label, trs):
        if not trs:
            return f"    {label:<40}{0:>4}"
        pct = sorted((t['pct'] for t in trs), reverse=True)
        g = lambda part: f"{statistics.fmean(t['pct'] for t in part):>+7.2f}% ({len(part):>3})" if part else f"{'—':>14}"
        a, b = [t for t in trs if t['day'] < cut], [t for t in trs if t['day'] >= cut]
        return (f"    {label:<40}{len(trs):>4} {100 * sum(x > 0 for x in pct) / len(pct):>4.0f}% {statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% "
                f"{(statistics.fmean(pct[1:]) if len(pct) > 1 else float('nan')):>+8.2f}% {100 * sum(x >= 20 for x in pct) / len(pct):>6.0f}% | {g(a):>16} {g(b):>16}")

    print("\n15) Which POPs: the rule as set by what is known of the stock at the alert (ran = trades that made +20% or more)")
    print(f"    {'':<40}{'n':>4} {'win':>5} {'avg':>8} {'median':>7} {'no best1':>9} {'ran':>7} | {'first half':>16} {'second half':>16}")
    CUTS15 = []
    if args.news:
        CUTS15 += [("news before the POP (last 16 hours)", [
            ("published in the 30 minutes before", lambda p: p['news_age'] is not None and p['news_age'] <= 30),
            ("30 minutes to 2 hours before", lambda p: p['news_age'] is not None and 30 < p['news_age'] <= 120),
            ("2 to 16 hours before", lambda p: p['news_age'] is not None and p['news_age'] > 120),
            ("none", lambda p: p['has_news'] is False),
            ("any (the three above)", lambda p: p['has_news'] is True)]),
            ("the news' catalyst reading (best, not bearish)", [
            ("strong or major (impact 40 and over)", lambda p: p['impact'] is not None and p['impact'] >= 40),
            ("weak (under 40)", lambda p: p['impact'] is not None and p['impact'] < 40),
            ("no news, or none read", lambda p: p['impact'] is None)])]
    CUTS15 += [("float", [
        ("under 2M", lambda p: p['flt'] is not None and p['flt'] < 2),
        ("2M to 5M", lambda p: p['flt'] is not None and 2 <= p['flt'] < 5),
        ("5M to 15M", lambda p: p['flt'] is not None and 5 <= p['flt'] < 15),
        ("15M and over", lambda p: p['flt'] is not None and p['flt'] >= 15)]),
        ("the two conditions of the automation", [
        ("both pass (pop 12%+, RVol 1m 12,000%+)", both),
        ("one or both fail", lambda p: not both(p))])]
    for title, groups in CUTS15:
        print(f"  {title}")
        for label, want in groups:
            print(cut_line(label, trades_of(pops, SET, want=want)))

    print("\n16) Keeping more of a runner: how much is sold at +10%, and how far the rest trails (buy stop +7%, stop −10% and to the entry at +10%)")
    print(f"    {'':<40}{'n':>4} {'win':>5} {'avg':>8} {'median':>7} {'no best1':>9} {'ran':>7} | {'first half':>16} {'second half':>16}")
    KEEP = [("half sold at +10%, the rest trails 20% (set)", 0.5, 20.0), ("a third sold at +10%", 1 / 3, 20.0), ("a quarter sold at +10%", 0.25, 20.0),
            ("nothing sold at +10% (all of it trails)", 0.0, 20.0), ("two thirds sold at +10%", 2 / 3, 20.0),
            ("half sold, the rest trails 10%", 0.5, 10.0), ("half sold, the rest trails 15%", 0.5, 15.0),
            ("half sold, the rest trails 25%", 0.5, 25.0), ("half sold, the rest trails 30%", 0.5, 30.0),
            ("a third sold, the rest trails 25%", 1 / 3, 25.0)]
    for label, portion, trail in KEEP:
        print(cut_line(label, trades_of(pops, (('stop', 7.0), ('built', 10.0, 10.0, 10.0, portion, trail)))))

    # IBKR's two price plans as of 2026, per order: fixed $0.005 a share, at least $1, at most 1% of the
    # order's value, exchange fees included; tiered $0.0035 a share, at least $0.35, at most 1%, plus
    # the exchange's fee for an order that takes liquidity (about $0.003 a share; 0.3% of the value
    # under $1 a share) and $0.0002 a share of clearing. The buy stop and a stop sell take liquidity;
    # the take-profit is a resting limit. Regulatory fees (cents) are left out.
    def order_fee(plan, value, shares, price, takes):
        if value <= 0:
            return 0.0
        if plan == 'fixed':
            return min(max(1.0, 0.005 * shares), 0.01 * value)
        fee = min(max(0.35, 0.0035 * shares), 0.01 * value) + 0.0002 * shares
        return fee + ((0.003 * shares if price >= 1 else 0.003 * value) if takes else 0.0)

    print("\n17) What a trade costs: commission in % of the trade, by its size and by IBKR's price plan (the rule as set)")
    print(f"    {'':<28}{'n':>4} {'avg before':>11} | " + ' | '.join(f"{'$' + format(a, ',') + ': fee':>12} {'net':>8}" for a in (200, 400, 1000)))
    trs = trades_of(pops, SET)
    if trs:
        gross = statistics.fmean(t['pct'] for t in trs)
        for plan in ('fixed', 'tiered'):
            cells = []
            for amount in (200, 400, 1000):
                fees = []
                for t in trs:
                    shares = amount / t['E']
                    total = order_fee(plan, amount, shares, t['E'], True)
                    for frac, takes in (t['legs'] or [(1.0, True)]):
                        total += order_fee(plan, amount * frac, shares * frac, t['E'], takes)
                    fees.append(100 * total / amount)
                cells.append(f"{statistics.fmean(fees):>11.2f}% {gross - statistics.fmean(fees):>+7.2f}%")
            print(f"    {plan:<28}{len(trs):>4} {gross:>+10.2f}% | " + ' | '.join(cells))
        by_price = [("under $1", lambda t: t['E'] < 1), ("$1 to $3", lambda t: 1 <= t['E'] < 3), ("$3 and over", lambda t: t['E'] >= 3)]
        print("    at $200 a trade, by the price of the stock: " + '; '.join(
            f"{name} ({sum(1 for t in trs if pick(t))} trades): fixed "
            f"{statistics.fmean(100 * (order_fee('fixed', 200, 200 / t['E'], t['E'], True) + sum(order_fee('fixed', 200 * f, 200 / t['E'] * f, t['E'], k) for f, k in (t['legs'] or [(1.0, True)]))) / 200 for t in trs if pick(t)):.2f}%, tiered "
            f"{statistics.fmean(100 * (order_fee('tiered', 200, 200 / t['E'], t['E'], True) + sum(order_fee('tiered', 200 * f, 200 / t['E'] * f, t['E'], k) for f, k in (t['legs'] or [(1.0, True)]))) / 200 for t in trs if pick(t)):.2f}%"
            for name, pick in by_price if any(pick(t) for t in trs)))
    if not full:
        return
    # ---- 7: by hour
    print("\n7) The rule as asked against the rule as it is now, by the hour of the alert (New York)")
    print(f"  {'':<14}| {'band entry, band exit':^40} | {'buy stop +5%, the automation' + chr(39) + 's exit':^40}")
    print(f"  {'':<14}| {'n':>4} {'win':>5} {'avg':>8} {'median':>7} {'no best1':>9} | {'n':>4} {'win':>5} {'avg':>8} {'median':>7} {'no best1':>9}")
    for name, lo, hi in (("04:00–07:00", 240, 420), ("07:00–09:30", 420, 570), ("09:30–11:00", 570, 660), ("11:00–16:00", 660, 960), ("16:00–20:00", 960, 1200)):
        cells = []
        for rule in (ASKED, NOW):
            trs = trades_of(pops, rule, lo, hi)
            if trs:
                pct = sorted((t['pct'] for t in trs), reverse=True)
                cells.append(f"{len(trs):>4} {100 * sum(x > 0 for x in pct) / len(pct):>4.0f}% {statistics.fmean(pct):>+7.2f}% {statistics.median(pct):>+6.1f}% "
                             f"{(statistics.fmean(pct[1:]) if len(pct) > 1 else float('nan')):>+8.2f}%")
            else:
                cells.append(f"{0:>4}")
        print(f"  {name:<14}| {cells[0]:<40} | {cells[1]:<40}")


def listing(pops, title):
    names = {x.strip().upper() for x in args.list.split(',') if x.strip()}
    hm = lambda t: f"{t // 60:02d}:{t % 60:02d}"
    print(f"\n{title}")
    for p in pops:
        if p['ticker'] not in names:
            continue
        run, up, i = p['run'], p['upper'], p['i']
        desc = []
        for k in (i, i + 1, i + 2):
            o, h, l, c = run[k][1:5]
            desc.append(f"{hm(run[k][0])} o {o:.4g} c {c:.4g} {'green' if green(run, k) else 'red'}, line {up[k]:.4g} ({'above' if c > up[k] else 'under'})")
        tr, now = trade(p, 'band', 'band'), trade(p, 'stop', 'built')
        res = "no trade" if tr is None else f"bought {tr['E']:.4g}, {tr['pct']:+.1f}% in {tr['held']} min ({tr['how']})"
        res_now = "no fill" if now is None else f"{now['pct']:+.1f}% ({now['how']})"
        print(f"  {p['day']} {p['ticker']:<5} ran {p['ran']:.1f}% | " + " | ".join(desc) + f" | as asked: {res} | now: {res_now}")


LEGEND = ("(win = trades that ended above the entry; avg / median = per trade, % of the entry, before costs; net = after commission on "
          f"${args.amount:g};\n no best 1 / 3 = the average without its best trades; min = the median minutes held. One trade per ticker a day in the hours.)")
print(f"SNAPSHOT CANDLES — {len(DAYS)} days ({DAYS[0]} → {DAYS[-1]}; halves split at {CUT}). Yellow POPs priced ${args.minprice:g} and over with a band: "
      f"{len(POPS):,}. Band: BB({args.bb}, {args.mult:g}) upper line on 1m closes. Green = close above {'the open' if args.green == 'open' else 'the close before'}.")
print(LEGEND)
report(POPS, len(DAYS), CUT)
if args.list:
    listing(POPS, "Yellow POPs of the named tickers on our snapshot candles (New York time): the POP candle, the two after it, the rule as asked, the rule as it is now")

if args.candles:
    TRUE, missed = true_pops(POPS)
    same = [p['snapshot'] for p in TRUE]
    days = sorted({p['day'] for p in TRUE})
    if not TRUE:
        sys.exit("\nno POP has true candles: is --candles-from inside Yahoo's 30 days?")
    mid = days[len(days) // 2]
    print(f"\n\n{'=' * 150}\nTRUE CANDLES (Yahoo 1m) — the yellow POPs our bars found from {args.candles_from} on: {len(TRUE)} on {len(days)} days "
          f"({days[0]} → {days[-1]}; halves split at {mid}); {missed} more had no usable candles. The band is the chart's own.")
    report(TRUE, len(days), mid, full=False)
    print(f"\n\n{'-' * 150}\nTHE SAME {len(same)} POPs ON OUR SNAPSHOT CANDLES, for the comparison")
    report(same, len(days), mid, full=False)
    # How often the two kinds of candle agree on the rule's entry.
    agree = sum(1 for p in TRUE if (enter_band(p) is None) == (enter_band(p['snapshot']) is None))
    print(f"\nThe entry as asked: the two kinds of candle agree (trade or no trade) on {agree} of {len(TRUE)} POPs ({100 * agree / len(TRUE):.0f}%).")

    # ---- 8: the waiting buy on the two kinds of candle. A true candle's high holds every print of
    # the minute; ours is the highest of about three snapshots, so a spike between two of them is
    # not in it. A buy stop that such a spike fills is a fill our bars never showed.
    print(f"\n8) The buy stop +{args.off:g}% on the two kinds of candle, the same {len(TRUE)} POPs (every one, not one a day); the outcome is always read on the true candles")
    print(f"   {'':<46}{'POPs':>5} {'TP first':>9} {'+20/−10 avg':>12} {'as built avg':>13} {'median':>8} {'band exit avg':>14}")
    groups = (("filled on both kinds", lambda a, b: a and b), ("filled on the true candles only (a spike)", lambda a, b: a and not b),
              ("filled on ours only", lambda a, b: b and not a), ("every fill on the true candles", lambda a, b: a))
    for label, pick in groups:
        rows_ = []
        for p in TRUE:
            e_true, e_snap = enter_stop(p), enter_stop(p['snapshot'])
            if not pick(e_true is not None, e_snap is not None):
                continue
            if e_true is None:
                rows_.append(None)
                continue
            j, E, same = e_true
            rows_.append((exit_plain(p, j, E, same, inside=True)[:2], exit_built(p, j, E, same, half=10.0, inside=True)[0], exit_band(p, j, E, filled_inside=True)[0]))
        done = [r for r in rows_ if r is not None]
        if not done:
            print(f"   {label:<46}{len(rows_):>5}")
            continue
        print(f"   {label:<46}{len(rows_):>5} {100 * sum(r[0][1] == 'tp' for r in done) / len(done):>8.0f}% {statistics.fmean(r[0][0] for r in done):>+11.2f}% "
              f"{statistics.fmean(r[1] for r in done):>+12.2f}% {statistics.median(r[1] for r in done):>+7.1f}% {statistics.fmean(r[2] for r in done):>+13.2f}%")
    # What the fill candle did: how far above the level it went, and where it closed against it.
    spikes = []
    for p in TRUE:
        e_true, e_snap = enter_stop(p), enter_stop(p['snapshot'])
        if e_true is not None and e_snap is None:
            j, E, same = e_true
            spikes.append((same / E - 1) * 100)
    if spikes:
        print(f"   The fills only the true candles show: the candle that filled them closed a median {statistics.median(spikes):+.1f}% from the fill price; "
              f"{sum(1 for x in spikes if x < 0)} of {len(spikes)} closed under it.")
    if args.list:
        listing(TRUE, "Yellow POPs of the named tickers on TRUE candles (New York time)")
    if args.plan:
        # "what if we calculate aprx. profit for 30 days with our current settings and also with the
        # float condition?" (the operator, 2026-11-29). The settings of their file that evening: buy
        # stop +7%, a quarter sold at +10%, stop −10% and to the entry at +10%, the rest trailing 20%,
        # $400 a trade, both conditions; in its two ranges (04:00–05:00, 09:30–11:00 New York), one
        # trade per ticker a day. Dollars after IBKR's fixed commission, on the two periods that share
        # no day (A: Yahoo's candles; B: our candles before them), and what that is over 30 days.
        start = datetime.date.fromisoformat(args.candles_from)
        A, B = TRUE, [p for p in POPS if p['day'] < start]
        nA, nB = len(days), sum(1 for d in DAYS if d < start)
        amount = args.grid_amount
        SPEC = (('stop', 7.0), ('built', 10.0, 10.0, 10.0, 0.25, 20.0))
        in_ranges = lambda p: 240 <= p['t'] < 300 or 570 <= p['t'] < 660
        small = lambda p: p['flt'] is None or p['flt'] < 15

        def fee(t):
            shares = amount / t['E']
            one = lambda value, sh: min(max(1.0, 0.005 * sh), 0.01 * value) if value > 0 else 0.0
            return one(amount, shares) + sum(one(amount * f, shares * f) for f, _ in (t['legs'] or [(1.0, True)]))

        print(f"\n\n{'=' * 150}\nTHE OPERATOR'S SETTINGS (buy +7%, a quarter at +10%, stop −10% → the entry at +10%, the rest trailing 20%, ${amount:g} a trade): "
              f"dollars after commission.\nA = Yahoo's candles, {days[0]} → {days[-1]} ({nA} days); B = our candles before them ({nB} days). The replica's POPs.")
        print(f"  {'':<52} | {'A: n':>4} {'win':>5} {'avg':>8} {'$ a day':>8} {'30 days':>9} {'no best1':>9} | {'B: n':>4} {'win':>5} {'avg':>8} {'$ a day':>8} {'30 days':>9} {'no best1':>9}")
        for where, place in (("in its two ranges", in_ranges), ("all day", lambda p: True)):
            for cname, cond in (("no conditions", lambda p: True), ("both conditions (as set)", both), ("both, and float under 15M", lambda p: both(p) and small(p)),
                                ("both, and float under 10M", lambda p: both(p) and (p['flt'] is None or p['flt'] < 10))):
                cells = []
                for pool, nd in ((A, nA), (B, nB)):
                    trs = trades_of(pool, SPEC, want=lambda p: place(p) and cond(p))
                    usd = sorted((amount * t['pct'] / 100 - fee(t) for t in trs), reverse=True)
                    if not trs:
                        cells.append(f"{0:>4}{'':<46}")
                        continue
                    cells.append(f"{len(trs):>4} {100 * sum(t['pct'] > 0 for t in trs) / len(trs):>4.0f}% {statistics.fmean(t['pct'] for t in trs):>+7.2f}% "
                                 f"{sum(usd) / nd:>+7.2f}$ {30 * sum(usd) / nd:>+8.0f}$ {30 * sum(usd[1:]) / nd:>+8.0f}$")
                print(f"  {where + ', ' + cname:<52} | {cells[0]} | {cells[1]}")
        # How many trades a range has had on its busiest day: the budget is five.
        busiest = {}
        for pool in (A, B):
            for t in trades_of(pool, SPEC, want=lambda p: in_ranges(p) and both(p)):
                key = (t['day'], t['t'] < 300)
                busiest[key] = busiest.get(key, 0) + 1
        print(f"  (the most trades one range had in a day, with both conditions: {max(busiest.values()) if busiest else 0}; the budget is 5)")

        # The hours. "yes, profit is the aim, lets measure that range too" (07:00–16:00 New York, 17:00–02:00
        # the operator's). The same settings and conditions under other hours; a range buys at most five
        # trades a day (the first five alerts of the day that fill), as its budget has it.
        HOURS_SETS = (("04:00–05:00 and 09:30–11:00 (as set)", ((240, 300), (570, 660))),
                      ("09:30–11:00 alone", ((570, 660),)),
                      ("07:00–11:00", ((420, 660),)),
                      ("07:00–16:00 (the one asked about)", ((420, 960),)),
                      ("07:00–09:30 and 09:30–16:00, two budgets", ((420, 570), (570, 960))),
                      ("09:30–16:00", ((570, 960),)),
                      ("04:00–16:00", ((240, 960),)),
                      ("07:00–20:00", ((420, 1200),)),
                      ("04:00–20:00 (all day)", ((240, 1200),)))
        print(f"\nThe same settings and both conditions, by the hours it trades in (at most 5 trades a range a day)")
        print(f"  {'':<44} | {'A: n':>4} {'win':>5} {'avg':>8} {'$ a day':>8} {'30 days':>9} {'no best1':>9} {'cut':>4} | {'B: n':>4} {'win':>5} {'avg':>8} {'$ a day':>8} {'30 days':>9} {'no best1':>9} {'cut':>4} | {'B by half: 30 days':>22}")
        for name, ranges in HOURS_SETS:
            inside = lambda p, ranges=ranges: any(lo <= p['t'] < hi for lo, hi in ranges)
            cells, halves_b = [], ''
            for key, pool, nd in (('A', A, nA), ('B', B, nB)):
                trs = trades_of(pool, SPEC, want=lambda p: inside(p) and both(p))
                kept, cut_n, seen = [], 0, {}
                for t in sorted(trs, key=lambda t: (t['day'], t['t'])):
                    r_ix = next(i for i, (lo, hi) in enumerate(ranges) if lo <= t['t'] < hi)
                    k = (t['day'], r_ix)
                    seen[k] = seen.get(k, 0) + 1
                    if seen[k] <= 5:
                        kept.append(t)
                    else:
                        cut_n += 1
                usd = sorted((amount * t['pct'] / 100 - fee(t) for t in kept), reverse=True)
                if not kept:
                    cells.append(f"{0:>4}{'':<51}")
                    continue
                cells.append(f"{len(kept):>4} {100 * sum(t['pct'] > 0 for t in kept) / len(kept):>4.0f}% {statistics.fmean(t['pct'] for t in kept):>+7.2f}% "
                             f"{sum(usd) / nd:>+7.2f}$ {30 * sum(usd) / nd:>+8.0f}$ {30 * sum(usd[1:]) / nd:>+8.0f}$ {cut_n:>4}")
                if key == 'B':
                    b_days = sorted(d for d in DAYS if d < start)
                    mid_b = b_days[len(b_days) // 2]
                    h1 = sum(amount * t['pct'] / 100 - fee(t) for t in kept if t['day'] < mid_b)
                    h2 = sum(amount * t['pct'] / 100 - fee(t) for t in kept if t['day'] >= mid_b)
                    halves_b = f"{30 * h1 / (len(b_days) // 2):>+8.0f}$ / {30 * h2 / (len(b_days) - len(b_days) // 2):>+8.0f}$"
            print(f"  {name:<44} | {cells[0]} | {cells[1]} | {halves_b:>22}")

        # The $0.50 floor. "after these filters and changing the trade amount, should/can we remove 0.5
        # minPrice?" (the operator, 2026-11-30). Their file now: the three ranges 04:00–05:00, 07:00–09:30
        # and 09:30–16:00 New York, both conditions and the band no wider than 9.6% before the pop. The
        # trades by the alert's price; a run with --minprice 0 has the POPs under $0.50 (the default
        # leaves them out and the first rows are then empty). `fee` is the commission of the trade's
        # orders in % of the amount: IBKR's fixed rate is $0.005 a share capped at 1% of the order, so
        # under $0.50 every order pays the full 1%.
        NOW = ((240, 300), (420, 570), (570, 960))
        in_now = lambda p: any(lo <= p['t'] < hi for lo, hi in NOW)
        narrow = lambda p: p['bw'] is not None and p['bw'] <= 9.6
        PRICES = (("under $0.50", 0.0, 0.5), ("$0.50 to $1", 0.5, 1.0), ("$1 to $2", 1.0, 2.0), ("$2 and over", 2.0, 1e9),
                  ("$0.50 and over (the floor as set)", 0.5, 1e9), ("every price (no floor)", 0.0, 1e9))
        print(f"\nThe $0.50 floor: the same settings in the three ranges of the file now (04:00–05:00, 07:00–09:30, 09:30–16:00), by the alert's price"
              + ("" if args.minprice <= 0 else f"   [--minprice {args.minprice:g}: no POP under it in this run]"))
        for cname, cond in (("both conditions and the band limit 9.6% (as set now)", lambda p: both(p) and narrow(p)), ("both conditions, no band limit", both),
                            ("no conditions", lambda p: True)):
            print(f"  {cname}")
            print(f"  {'':<38} | {'A: n':>4} {'win':>5} {'avg':>8} {'median':>7} {'fee':>6} {'$ a day':>8} {'30 days':>9} {'no best1':>9} | {'B: n':>4} {'win':>5} {'avg':>8} {'median':>7} {'fee':>6} {'$ a day':>8} {'30 days':>9} {'no best1':>9}")
            for label, lo_, hi_ in PRICES:
                cells = []
                for pool, nd in ((A, nA), (B, nB)):
                    trs = trades_of(pool, SPEC, want=lambda p: in_now(p) and cond(p) and lo_ <= p['alert'] < hi_)
                    if not trs:
                        cells.append(f"{0:>4}{'':<60}")
                        continue
                    usd = sorted((amount * t['pct'] / 100 - fee(t) for t in trs), reverse=True)
                    cells.append(f"{len(trs):>4} {100 * sum(t['pct'] > 0 for t in trs) / len(trs):>4.0f}% {statistics.fmean(t['pct'] for t in trs):>+7.2f}% "
                                 f"{statistics.median(t['pct'] for t in trs):>+6.1f}% {statistics.fmean(100 * fee(t) / amount for t in trs):>5.2f}% "
                                 f"{sum(usd) / nd:>+7.2f}$ {30 * sum(usd) / nd:>+8.0f}$ {30 * sum(usd[1:]) / nd:>+8.0f}$")
                print(f"    {label:<36} | {cells[0]} | {cells[1]}")
    if args.backs:
        # "…to measure BKs which are after the yellow POP, with the same settings and conditions", and then: "can we make
        # it work as a pullback, so fire bk when price touches the line, not when candle closes" (the operator, 2026-11-30).
        # For every yellow POP, on the same candles, the BK two ways:
        #   the bounce (the script's BACK, v48): within 20 candles of the POP and before a close under the basis, a low
        #     within 1% above the basis, then a green close above it with the basis rising and the MACD (12 26 9) green;
        #     known at that candle's close
        #   the touch (what is asked): the first candle after the POP whose low reaches the line, while the wait is on
        #     (no close under the basis before that candle, at most 20 candles after the POP). The line is the basis as
        #     the candle before left it (it does not move while the candle forms), with the script's 1% above it or
        #     without; known inside the candle, so the buy fills there, on the way down
        # The exit, the ranges and the conditions are the file's (a quarter at +10%, stop −10% and to the entry at
        # +10%, the rest trailing 20%; 04:00–05:00, 07:00–09:30, 09:30–16:00; the conditions read at the POP). A range
        # is asked of the candle that gives the signal. One trade per ticker a day. Dollars after commission.
        start = datetime.date.fromisoformat(args.candles_from)
        A, B = TRUE, [p for p in POPS if p['day'] < start]
        nA, nB = len(days), sum(1 for d in DAYS if d < start)
        amount = args.grid_amount
        WAIT, TOL = 20, 1.0
        NOW3 = ((240, 300), (420, 570), (570, 960))
        in_now = lambda t: any(lo <= t < hi for lo, hi in NOW3)
        narrow = lambda p: p['bw'] is not None and p['bw'] <= 9.6
        EXIT = dict(half=10.0, lock=10.0, sl=10.0, trail=20.0, portion=0.25)

        def ema(xs, n):
            """Pine's ta.ema: the first value is the SMA of the first n, na before it."""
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

        def find_bk(p):
            """→ dict(bounce=k or None, touch=(k, fill) or None, line=(k, fill) or None): the BK after the POP, three ways."""
            if 'bk' in p:
                return p['bk']
            run, i = p['run'], p['i']
            closes = [r[4] for r in run]
            basis = [None] * len(run)
            s = 0.0
            for k, c in enumerate(closes):
                s += c
                if k >= args.len:
                    s -= closes[k - args.len]
                if k >= args.len - 1:
                    basis[k] = s / args.len
            fast, slow = ema(closes, 12), ema(closes, 26)
            macd = [f - sl_ if f is not None and sl_ is not None else None for f, sl_ in zip(fast, slow)]
            sig = ema(macd, 9)
            out = dict(bounce=None, touch=None, line=None, basis=basis)
            touched = False
            for k in range(i + 1, min(len(run), i + WAIT + 1)):
                b, pb = basis[k], basis[k - 1]
                if b is None or pb is None:
                    break
                o, h, l, c = run[k][1:5]
                # the touch is asked first: it happens inside the candle, before the close that may end the run
                if out['touch'] is None and l <= pb * (1 + TOL / 100):
                    out['touch'] = (k, min(o, pb * (1 + TOL / 100)))
                if out['line'] is None and l <= pb:
                    out['line'] = (k, min(o, pb))
                if c < b:
                    break                                   # the run ends: no BACK after it
                if l <= b * (1 + TOL / 100):
                    touched = True
                if out['bounce'] is None and touched and c > o and c > b and b > pb and macd[k] is not None and sig[k] is not None and macd[k] > sig[k]:
                    out['bounce'] = k
            p['bk'] = out
            return out

        def result(p, t_min, j, E, tr_):
            legs = ([(EXIT['portion'], False)] if tr_['half_k'] is not None else []) + [(1.0 - EXIT['portion'] if tr_['half_k'] is not None else 1.0, True)]
            return dict(ticker=p['ticker'], day=p['day'], t=t_min, E=E, pct=tr_['pct'], how=tr_['how'], legs=legs, p=p, j=j, exit_k=tr_['exit_k'], exit_px=tr_['exit_px'], half_k=tr_['half_k'])

        def at_close(p, k):
            """Bought at the close of candle k (the price the alert carries)."""
            E = p['run'][k][4]
            return result(p, p['run'][k][0], k, E, built_trace(p, k, E, E, **EXIT))

        def at_fill(p, k, E, sl=None, line_out=False):
            """Bought inside candle k on the way down, at E: the candle's low came at or after the fill and is asked
            against the stop; its high may have come before, so only its close is taken as traded after the fill.
            `sl`: another stop than the file's; `line_out`: everything left is sold at the first close under the basis."""
            run = p['run']
            ex = dict(EXIT, sl=EXIT['sl'] if sl is None else sl)
            if run[k][3] <= E * (1 - ex['sl'] / 100):
                px = E * (1 - ex['sl'] / 100)
                return result(p, run[k][0], k, E, dict(pct=(px * (1 - args.slip / 100) / E - 1) * 100, how='stop', half_k=None, exit_k=k, exit_px=px))
            q = p
            if line_out:
                basis = find_bk(p)['basis']
                end = next((m for m in range(k, len(run)) if basis[m] is not None and run[m][4] < basis[m]), len(run) - 1)
                q = dict(p, run=run[:end + 1])            # the trace's "end of the day" is then that close
            return result(p, run[k][0], k, E, built_trace(q, k, E, run[k][4], seen=run[k][4], **ex))

        def stop_above(p, k, price, off=7.0, same_candle=False):
            """The automation's waiting buy `off` % above `price`, placed at candle k (a touch: inside it, so a close of
            that candle above the trigger has filled it)."""
            run = p['run']
            level = price * (1 + off / 100)
            if same_candle and run[k][4] >= level:
                return result(p, run[k][0], k, level, built_trace(p, k, level, run[k][4], seen=run[k][4], **EXIT))
            e = enter_stop(dict(p, i=k, alert=price), off=off)
            if e is None:
                return None
            j, px, same = e
            return result(p, run[k][0], j, px, built_trace(p, j, px, same, inside=True, **EXIT))

        def pop_trade(p):
            e = enter_stop(p, off=7.0)
            if e is None:
                return None
            j, px, same = e
            return result(p, p['t'], j, px, built_trace(p, j, px, same, inside=True, **EXIT))

        def bk(kind, how):
            def make(p):
                f = find_bk(p)
                if kind == 'bounce':
                    if f['bounce'] is None:
                        return None
                    k = f['bounce']
                    return at_close(p, k) if how == 'at' else stop_above(p, k, p['run'][k][4])
                if f[kind] is None:
                    return None
                k, fill = f[kind]
                if how == 'stop':
                    return stop_above(p, k, fill, same_candle=True)
                return at_fill(p, k, fill, sl=5.0 if how == 'sl5' else None, line_out=how == 'line_out')
            return make

        WAYS = (("the POP: buy stop +7% (what it does now)", pop_trade),
                ("the BK at the bounce's close (as it fires now): bought at its price", bk('bounce', 'at')),
                ("…the same BK with the buy stop +7% above it", bk('bounce', 'stop')),
                ("the BK at the touch, 1% above the line (asked): bought there", bk('touch', 'at')),
                ("…at the touch of the line itself: bought there", bk('line', 'at')),
                ("…the touch (1% above), stop −5% in place of −10%", bk('touch', 'sl5')),
                ("…the touch (1% above), out at the first close under the line", bk('touch', 'line_out')),
                ("…the touch (1% above) with the buy stop +7% above it", bk('touch', 'stop')))

        def fee_bk(t):
            shares = amount / t['E']
            one = lambda value, sh: min(max(1.0, 0.005 * sh), 0.01 * value) if value > 0 else 0.0
            return one(amount, shares) + sum(one(amount * f, shares * f) for f, _ in t['legs'])

        def run_way(pool, make, cond, skip=frozenset()):
            seen, out = set(), []
            for p in pool:
                key = (p['ticker'], p['day'])
                if key in seen or key in skip or not cond(p) or p['alert'] < args.minprice:
                    continue
                t = make(p)
                if t is None or not in_now(t['t']) or t['E'] < args.minprice:
                    continue
                seen.add(key)
                out.append(t)
            return out

        def cell(trs, nd):
            if not trs:
                return f"{0:>4}{'':<50}"
            usd = sorted((amount * t['pct'] / 100 - fee_bk(t) for t in trs), reverse=True)
            return (f"{len(trs):>4} {100 * sum(t['pct'] > 0 for t in trs) / len(trs):>4.0f}% {statistics.fmean(t['pct'] for t in trs):>+7.2f}% "
                    f"{statistics.median(t['pct'] for t in trs):>+6.1f}% {100 * sum(t['how'] == 'stop' for t in trs) / len(trs):>6.0f}% "
                    f"{30 * sum(usd) / nd:>+8.0f}$ {30 * sum(usd[1:]) / nd:>+8.0f}$")

        print(f"\n\n{'=' * 150}\nTHE BK AFTER A YELLOW POP, under the operator's settings (a quarter at +10%, stop −10% → the entry at +10%, the rest trailing 20%, ${amount:g} a trade,\n"
              f"the three ranges, one trade per ticker a day). A = Yahoo's candles, {days[0]} → {days[-1]} ({nA} days); B = our candles before them ({nB} days). The replica's POPs.")
        for pool, name in ((A, 'A'), (B, 'B')):
            fs = [find_bk(p) for p in pool]
            gap = lambda key: [f[key][0] - p['i'] if key != 'bounce' else f[key] - p['i'] for p, f in zip(pool, fs) if f[key] is not None]
            under = lambda key: [((f[key][1] if key != 'bounce' else p['run'][f[key]][4]) / p['alert'] - 1) * 100 for p, f in zip(pool, fs) if f[key] is not None]
            parts = []
            for key, label in (('touch', 'a touch (1% above the line)'), ('line', 'a touch of the line itself'), ('bounce', "a bounce's close")):
                g, u = gap(key), under(key)
                parts.append(f"{label}: {len(g)} ({100 * len(g) / max(1, len(pool)):.0f}%), a median {statistics.median(g):.0f} candles after the POP at {statistics.median(u):+.1f}% from its price" if g else f"{label}: 0")
            print(f"  {name}: {len(pool)} yellow POPs. " + '; '.join(parts))
        HEADB = f"{'n':>4} {'win':>5} {'avg':>8} {'median':>7} {'stopped':>7} {'30 days':>9} {'no best1':>9}"
        for cname, cond in (("both conditions and the band limit 9.6% (as set now)", lambda p: both(p) and narrow(p)), ("both conditions, no band limit", both),
                            ("no conditions", lambda p: True)):
            print(f"\n  {cname}")
            print(f"  {'':<70} | A: {HEADB} | B: {HEADB}")
            for label, make in WAYS:
                print(f"    {label:<68} | {cell(run_way(A, make, cond), nA):>53} | {cell(run_way(B, make, cond), nB):>53}")
            # What the touch would add to what it does now: the tickers the POP's own buy did not trade that day.
            cells = []
            for pool, nd in ((A, nA), (B, nB)):
                done = frozenset((t['ticker'], t['day']) for t in run_way(pool, pop_trade, cond))
                cells.append(cell(run_way(pool, bk('touch', 'at'), cond, skip=done), nd))
            print(f"    {'the touch on the tickers the POP buy did not trade (added to it)':<68} | {cells[0]:>53} | {cells[1]:>53}")
        if args.trades:
            clock_ = lambda p, k: datetime.datetime.combine(p['day'], datetime.time(p['run'][k][0] // 60, p['run'][k][0] % 60), ET).astimezone(zoneinfo.ZoneInfo(args.tz)).strftime('%H:%M')
            print(f"\n  The touch trades (1% above the line, bought there) on Yahoo's candles, both conditions, no band limit; times in {args.tz}")
            print(f"  {'date':<11}{'ticker':<7}{'POP':>6} {'alert':>8} {'band':>6} | {'touch':>6} {'at':>8} | {'quarter':>7} | {'out':>6} {'at':>8} {'how':<26} | {'result':>7}")
            for t in sorted(run_way(A, bk('touch', 'at'), both), key=lambda t: (t['day'], t['t'])):
                p = t['p']
                print(f"  {p['day']:%Y-%m-%d} {p['ticker']:<7}{clock_(p, p['i']):>6} {p['alert']:>8.4g} {(f'{p['bw']:.1f}%' if p['bw'] is not None else '—'):>6} | {clock_(p, t['j']):>6} {t['E']:>8.4g} | "
                      f"{(clock_(p, t['half_k']) if t['half_k'] is not None else '—'):>7} | {clock_(p, t['exit_k']):>6} {t['exit_px']:>8.4g} {t['how']:<26} | {t['pct']:>+6.1f}%")
    if args.grid:
        # "What are the most profitable settings, with $2000/$400? (btw, not 'all trails')" (the operator,
        # 2026-11-29). Every combination of the settings on two periods that share no day: A, Yahoo's
        # candles from --candles-from on; B, our candles before it. Dollars a day after IBKR's fixed
        # commission on --grid-amount a trade. A combination that is the best of several hundred on a
        # few dozen trades is mostly luck, so the settings are read two ways: each setting's average
        # over every combination that has it (a setting that is better in both periods is worth
        # something), and the combinations by the sum of their two ranks.
        start = datetime.date.fromisoformat(args.candles_from)
        A, B = TRUE, [p for p in POPS if p['day'] < start]
        nA, nB = len(days), sum(1 for d in DAYS if d < start)
        amount = args.grid_amount

        def fee_usd(t):
            shares = amount / t['E']
            one = lambda value, sh: min(max(1.0, 0.005 * sh), 0.01 * value) if value > 0 else 0.0
            return one(amount, shares) + sum(one(amount * f, shares * f) for f, _ in (t['legs'] or [(1.0, True)]))

        CONDS = (("no conditions", lambda p: True), ("both conditions", both),
                 ("both, float under 15M", lambda p: both(p) and (p['flt'] is None or p['flt'] < 15)))
        rows_ = []
        for cname, cond in CONDS:
            for off in (5.0, 6.0, 7.0, 8.0):
                for tp in (10.0, 15.0, 20.0):
                    for portion in (0.5, 1 / 3, 0.25):
                        for lock in sorted({10.0, tp}):
                            for trail in (15.0, 20.0, 25.0):
                                spec = (('stop', off), ('built', tp, lock, 10.0, portion, trail))
                                cells = []
                                for pool, nd in ((A, nA), (B, nB)):
                                    trs = trades_of(pool, spec, want=cond)
                                    usd = sum(amount * t['pct'] / 100 - fee_usd(t) for t in trs)
                                    cells.append(dict(n=len(trs), win=100 * sum(t['pct'] > 0 for t in trs) / len(trs) if trs else 0.0,
                                                      avg=statistics.fmean(t['pct'] for t in trs) if trs else 0.0, day=usd / nd))
                                rows_.append(dict(cond=cname, off=off, tp=tp, portion=portion, lock=lock, trail=trail, A=cells[0], B=cells[1]))
        for key in ('A', 'B'):
            for rank, r in enumerate(sorted(rows_, key=lambda r: -r[key]['day'])):
                r['rank' + key] = rank + 1
        frac = lambda x: {0.5: 'half', 1 / 3: 'a third', 0.25: 'a quarter'}[x]
        print(f"\n\n{'=' * 150}\nEVERY COMBINATION ({len(rows_)}): dollars a day after commission at ${amount:g} a trade. "
              f"A = Yahoo's candles, {days[0]} → {days[-1]} ({nA} days); B = our candles, {DAYS[0]} → the day before ({nB} days). All day, one trade per ticker a day.")
        print("\nG1) Each setting by itself: the average dollars a day over every combination that has it")
        print(f"  {'':<34}{'A $/day':>9} {'B $/day':>9}")
        for title, field, show in (("conditions", 'cond', str), ("the buy stop above the alert", 'off', lambda x: f"+{x:g}%"),
                                   ("the take-profit", 'tp', lambda x: f"+{x:g}%"), ("sold at the take-profit", 'portion', frac),
                                   ("the stop to the entry at", 'lock', lambda x: f"+{x:g}%"), ("the rest trails", 'trail', lambda x: f"{x:g}%")):
            print(f"  {title}")
            for value in dict.fromkeys(r[field] for r in rows_):
                part = [r for r in rows_ if r[field] == value]
                print(f"    {show(value):<32}{statistics.fmean(r['A']['day'] for r in part):>+8.2f}$ {statistics.fmean(r['B']['day'] for r in part):>+8.2f}$")

        def grid_line(r):
            return (f"  {r['cond']:<22} +{r['off']:g}%  +{r['tp']:>2g}%  {frac(r['portion']):<10} +{r['lock']:>2g}%  {r['trail']:>2g}% | "
                    f"{r['A']['n']:>3} {r['A']['win']:>4.0f}% {r['A']['avg']:>+6.2f}% {r['A']['day']:>+7.2f}$ #{r['rankA']:<3} | "
                    f"{r['B']['n']:>3} {r['B']['win']:>4.0f}% {r['B']['avg']:>+6.2f}% {r['B']['day']:>+7.2f}$ #{r['rankB']:<3}")

        head = (f"  {'conditions':<22} {'buy':>4} {'TP':>5}  {'sold':<10} {'entry':>4} {'trail':>4} | {'A: n':>3} {'win':>5} {'avg':>7} {'$/day':>8} {'rank':<4} | "
                f"{'B: n':>3} {'win':>5} {'avg':>7} {'$/day':>8} {'rank':<4}")
        print("\nG2) The combinations that rank best in both periods (by the sum of the two ranks)")
        print(head)
        for r in sorted(rows_, key=lambda r: r['rankA'] + r['rankB'])[:15]:
            print(grid_line(r))
        print("\nG3) Around the operator's settings (both conditions, buy +7%, half at +10%, to the entry at +10%, trail 20%): the buy stop, the take-profit and the part sold")
        print(head)
        for r in sorted(rows_, key=lambda r: (r['off'], r['tp'], -r['portion'])):
            if r['cond'] == 'both conditions' and r['off'] in (5.0, 7.0) and r['tp'] in (10.0, 20.0) and r['lock'] == 10.0 and r['trail'] == 20.0:
                print(grid_line(r))
        print("\nG4) The best five of each period alone (what picking by one period would have chosen, and where it stands in the other)")
        print(head)
        for key in ('rankA', 'rankB'):
            for r in sorted(rows_, key=lambda r: r[key])[:5]:
                print(grid_line(r))
            print()
    if args.trades:
        # Every trade of the rule as set (buy stop +5%, half at +10%, stop −10% and to the entry at
        # +10%, the rest trailing 20%), one per ticker a day, to be looked up on a chart. Times on
        # the clock of --tz; a true candle is named by the minute it opens.
        tz = zoneinfo.ZoneInfo(args.tz)

        def clock(p, k):
            row = p['run'][k]
            at = datetime.datetime.combine(row[5], datetime.time(row[0] // 60, row[0] % 60), ET).astimezone(tz)
            return at.strftime('%H:%M')

        print(f"\n\nTRADES of the rule as set, on true candles, times in {args.tz} (the candle's minute). 'cond' = passes the two conditions "
              f"(the pop {RAN_MIN}%+, RVol 1m {RV_MIN:,}%+). A stop's result has {args.slip:g}% of slippage in it.")
        print(f"  {'date':<11}{'ticker':<7}{'POP':>6} {'alert':>8} {'pop %':>6} {'cond':>5} | {'bought':>6} {'at':>8} | {'half +10%':>9} | {'out':>6} {'at':>8} {'how':<26} | {'result':>7}")
        seen = set()
        for p in TRUE:
            key = (p['ticker'], p['day'])
            e = enter_stop(p)
            if key in seen or e is None:
                continue
            seen.add(key)
            j, E, same = e
            tr = trace_built(p, j, E, same)
            day = datetime.datetime.combine(p['day'], datetime.time(p['t'] // 60, p['t'] % 60), ET).astimezone(tz)
            print(f"  {day:%Y-%m-%d} {p['ticker']:<7}{clock(p, p['i']):>6} {p['alert']:>8.4g} {p['ran']:>5.1f}% {'yes' if both(p) else 'no':>5} | "
                  f"{clock(p, j):>6} {E:>8.4g} | {(clock(p, tr['half_k']) if tr['half_k'] is not None else '—'):>9} | "
                  f"{clock(p, tr['exit_k']):>6} {tr['exit_px']:>8.4g} {tr['how']:<26} | {tr['pct']:>+6.1f}%")
