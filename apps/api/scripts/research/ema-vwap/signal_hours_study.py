"""POP, BACK or PULLBACK, and with which conditions? One test for all three, by the hour (2026-11-29)

The operator, shown that a yellow POP bought between 09:30 and 11:00 New York took profit first
on about half its trades: "what can we do to increase 49% win-rate? Maybe, add more conditions,
or choose another signal, such as BK, or Pullback, instead of POP?" (BK is the chart label of
BACK, the first pullback after a POP.)

Data     the rows export (Momentum rows → 1m bars from ~20-second snapshots, runs split where a
         name is off our screen for over 3 minutes), joined by (ticker, ts) to export-vwap.sql
         for the stored session VWAP (`-` in its place: no PULLBACK).
Signals  POP       script v49's, yellow (volume reading --volmin and over); bought the
                   automation's way, a buy stop --off % above the alert good for --valid candles
                   (and, for reference, at the alert's own price).
         BACK      script v48's (pop_back_study.py's rule: after a POP, a low back within --tol %
                   of the basis, then a green close above a rising basis with the MACD above its
                   signal, within --wait candles); bought at its close. Its own stop is a tick
                   under the lowest low after the run's highest high.
         PULLBACK  the script's state machine on the session line (pinesim.PullbackLine, as
                   ../vwap-pullback/study.py: armed by a high 15% above the line, PULLBACK on a
                   close back within 5% above it); bought at its close.
         All three: alerts priced --minprice and over on a stock up --gain % on the day.
Test     the same for each. "+20 / −10" and "+10 / −5": a take-profit and a stop from the entry,
         which a later candle reaches first (both in one candle = the stop; a stop fills --slip %
         under its level); "as built": the automation's exit (half at +20%, stop to the entry at
         +10%, the rest trailing 20%). A trade ends at the last price when our bars of that name
         end. No costs.
One a    the automation takes one trade per ticker a day, in its range: inside each stretch of
ticker   hours the trades are the first signal of each ticker in that stretch.
Halves   by date, before --cut and from it.
Tables   1: the three signals by the hour. 2: BACK and PULLBACK with stops of their own. 3: the
         yellow POP's trades by what is known at the alert (price, the day's gain, float, RVol,
         …), each cut at round numbers fixed beforehand, in both halves, and inside 09:30–11:00.
         4: the same over every POP, gray ones included (a bigger sample).
Caution  names already on the Momentum screen only; a few dozen trades a cell, so a difference
         of ten points between two cells is inside the noise unless both halves show it.

Run:  python signal_hours_study.py rows.csv.gz vwap.csv.gz [--cut 2026-10-09]
"""
import argparse, datetime, duckdb, os, statistics, sys

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
from pinesim import PullbackLine   # the Pine script's PULLBACK state machine, bar for bar

ap = argparse.ArgumentParser()
ap.add_argument('rows')
ap.add_argument('vwap')
ap.add_argument('--up', type=float, default=10.0)
ap.add_argument('--len', type=int, default=15)
ap.add_argument('--gain', type=float, default=10.0)
ap.add_argument('--volmin', type=float, default=10.0)
ap.add_argument('--minprice', type=float, default=0.5)
ap.add_argument('--off', type=float, default=5.0)
ap.add_argument('--valid', type=int, default=5)
ap.add_argument('--gap', type=float, default=1.0)
ap.add_argument('--wait', type=int, default=20, help='BACK: within N candles of the POP candle')
ap.add_argument('--tol', type=float, default=1.0, help='BACK: a low within this %% above the basis is the touch')
ap.add_argument('--slip', type=float, default=1.0)
ap.add_argument('--cut', default='2026-10-09')
ap.add_argument('--rv', choices=['max', 'last'], default='max',
                help="the stock's RVol 1m of a candle: the highest of its snapshots, or the last one (what the server holds when the alert arrives)")
args = ap.parse_args()
CUT = datetime.date.fromisoformat(args.cut)
MAX_GAP = 3
HAVE_VWAP = args.vwap != '-'
RV1 = "max(rv1)" if args.rv == 'max' else "arg_max(rv1, ts) filter (where rv1 is not null)"

con = duckdb.connect()
con.execute(f"create table raw as select * from read_csv_auto('{args.rows}', header=true)")
if HAVE_VWAP:
    con.execute(f"create table vw as select ticker, ts, try_cast(vwap as double) as vwap from read_csv_auto('{args.vwap}', header=true)")
else:
    con.execute("create table vw as select ticker, ts, cast(null as double) as vwap from raw where false")
HAVE = {r[0] for r in con.execute("describe raw").fetchall()}
num = lambda col: f"try_cast(r.{col} as double)" if col in HAVE else "cast(null as double)"
con.execute(f"""
create table bars as
with t as (
  select r.ticker, r.ts, try_cast(r.price as double) as price, try_cast(r.change_pct as double) as chg,
         try_cast(r.volume as double) as volume, timezone('America/New_York', to_timestamp(r.ts)) as et,
         {num('rel_vol_1min')} as rv1, {num('float_m')} as flt, v.vwap
  from raw r left join vw v on v.ticker = r.ticker and v.ts = r.ts)
select ticker, cast(et as date) as day, hour(et) * 60 + minute(et) as tmin,
       arg_min(price, ts) as o, max(price) as h, min(price) as l, arg_max(price, ts) as c,
       arg_max(chg, ts) as chg, arg_max(volume, ts) as vol, {RV1} as rv1, arg_max(flt, ts) as flt,
       arg_max(vwap, ts) filter (where vwap is not null and vwap > 0) as vw
from t
where hour(et) * 60 + minute(et) between 240 and 1199 and isodow(et) < 6
group by all""")
DAYS = [r[0] for r in con.execute("select distinct day from bars order by 1").fetchall()]
N_IN, N_OUT = sum(d < CUT for d in DAYS), sum(d >= CUT for d in DAYS)

POPS, BACKS, PULLS = [], [], []     # each in the order ticker, day, time


def ema(xs, n):
    a, out, e = 2 / (n + 1), [], None
    for x in xs:
        e = x if e is None else a * x + (1 - a) * e
        out.append(e)
    return out


class Path:
    """The candles after an entry: a view on the run (no copy), yielding o, h, l, c, the session VWAP."""
    __slots__ = ('run', 'k')

    def __init__(self, run, k):
        self.run, self.k = run, k

    def __iter__(self):
        run = self.run
        for i in range(self.k, len(run)):
            r = run[i]
            yield r[1], r[2], r[3], r[4], r[9]

    def __bool__(self):
        return self.k < len(self.run)

    def last(self):
        return self.run[-1][4]


def path_from(run, k):
    return Path(run, k)


def do_run(ticker, day, run, ctx):
    """One stretch of a ticker's day with no gap over 3 minutes. ctx carries what lasts the day."""
    n = len(run)
    pl = ctx['pl']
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
    macd = [f - sl for f, sl in zip(ema(closes, 12), ema(closes, 26))]
    hist = [m - sg for m, sg in zip(macd, ema(macd, 9))]
    inrun = popped = waiting = touched = False
    ran = top = 0.0
    pblow = None
    popbar = 0
    pop_yellow = False
    for i in range(n):
        t, o, h, l, c, chg, _, rv1, flt, vw = run[i]
        ctx['hi'] = max(ctx['hi'], h)
        gainer = chg is not None and chg >= args.gain
        # ---- PULLBACK: the session line's state machine, fed every candle that has a line
        if vw is not None:
            ev = pl.step(ctx['k'], h, c, vw, gainer, l)
            ctx['k'] += 1
            if ev == 1 and c >= args.minprice and i + 1 < n:
                PULLS.append(dict(ticker=ticker, day=day, t=t, E=c, same=c, path=path_from(run, i + 1), touch=pl.touches,
                                  fails=pl.alert_fails, line=vw, chg=chg))
        if i < args.len:
            continue
        b, pb = basis[i], basis[i - 1]
        if inrun and c < b:
            inrun = waiting = False
        elif not inrun and c > b and closes[i - 1] <= pb:
            inrun, popped, waiting, touched = True, False, False, False
            ran, top, pblow = 0.0, 0.0, None
        if not inrun:
            continue
        ran = max(ran, (h / b - 1) * 100)
        low_now = l if pblow is None else min(pblow, l)
        if not popped:
            if ran >= args.up:
                popped, waiting, touched, popbar, pop_yellow = True, True, False, i, False
                prev = bv[i - 22:i - 2] if i >= 23 else None
                m = sum(prev) / 20 if prev else None
                top3 = max(bv[i - 2:i + 1])
                rv = (top3 / m if m > 0 else (999.0 if top3 > 0 else None)) if m is not None else None
                if gainer and rv is not None and c >= args.minprice and i + 2 < n:
                    ctx['pops'] += 1
                    pop_yellow = rv >= args.volmin
                    level, fill = c * (1 + args.off / 100), None
                    for k in range(i + 1, min(n, i + args.valid + 1)):
                        ko, kh, kc = run[k][1], run[k][2], run[k][4]
                        if kh >= level:
                            px = max(level, ko)
                            if px <= level * (1 + args.gap / 100):
                                fill = (k, px, kc)
                            break
                    pop = dict(ticker=ticker, day=day, t=t, alert=c, yellow=pop_yellow, filled=fill is not None,
                               at_alert=dict(E=c, same=c, path=path_from(run, i + 1)),
                               price=c, chg=chg, flt=flt, rv1=rv1, volx=rv, ran=ran, age=t - ctx['first'],
                               off_high=(1 - c / ctx['hi']) * 100, pop_n=ctx['pops'], dollar=sum(bv[i - 2:i + 1]) * c,
                               vw_pct=(c / vw - 1) * 100 if vw is not None else None)
                    if fill is not None:
                        j, px, same = fill
                        pop.update(E=px, same=same, path=path_from(run, j + 1))
                    POPS.append(pop)
        elif waiting:
            if l <= b * (1 + args.tol / 100):
                touched = True
            if touched and c > o and c > b and b > pb and hist[i] > 0:
                waiting = False
                if gainer and c >= args.minprice and i + 1 < n:
                    tick = 0.01 if c >= 1 else 0.0001
                    BACKS.append(dict(ticker=ticker, day=day, t=t, E=c, same=c, path=path_from(run, i + 1), stop=low_now - tick,
                                      after_yellow=pop_yellow, since=i - popbar))
            elif i - popbar >= args.wait:
                waiting = False
        if h > top:
            top, pblow = h, None
        else:
            pblow = low_now


def do_day(ticker, day, bars):
    ctx = dict(pl=PullbackLine(dict(max_touches=0, window=None, touch_on='close')), k=0, hi=0.0, first=bars[0][0], pops=0)
    run, prev_t = [], None
    for row in bars:
        if prev_t is not None and row[0] - prev_t > MAX_GAP:
            if len(run) >= 2:
                do_run(ticker, day, run, ctx)
            run = []
        prev_t = row[0]
        run.append(row)
    if len(run) >= 2:
        do_run(ticker, day, run, ctx)


cur = con.execute("select ticker, day, tmin, o, h, l, c, chg, vol, rv1, flt, vw from bars order by ticker, day, tmin")
key, day_bars = None, []
while True:
    chunk = cur.fetchmany(200_000)
    if not chunk:
        break
    for row in chunk:
        k = (row[0], row[1])
        if k != key:
            if day_bars:
                do_day(key[0], key[1], day_bars)
            key, day_bars = k, []
        if row[6] is not None:
            day_bars.append(row[2:])
if day_bars:
    do_day(key[0], key[1], day_bars)


# ------------------------------------------------------------------ outcomes
def bracket(tr, tp, sl):
    """A take-profit and a stop from the entry → (% of the entry, 'tp' | 'sl' | 'end')."""
    E = tr['E']
    stop, target = E * (1 - sl / 100), E * (1 + tp / 100)
    if tr['same'] <= stop:
        return -sl - args.slip, 'sl'
    for o, h, l, c, _ in tr['path']:
        if l <= stop:
            return (min(stop, o) * (1 - args.slip / 100) / E - 1) * 100, 'sl'
        if h >= target:
            return tp, 'tp'
    last = tr['path'].last() if tr['path'] else tr['same']
    return (last / E - 1) * 100, 'end'


def built(tr, sl=10.0, half=20.0, lock=10.0, trail=20.0):
    """The automation's exit: half at +20%, the stop to the entry at +10%, the rest trailing 20% (careful order)."""
    E = tr['E']
    stop = E * (1 - sl / 100)
    if tr['same'] <= stop:
        return -sl - args.slip
    hi, size, banked = E, 1.0, 0.0
    for o, h, l, c, _ in tr['path']:
        if l <= stop:
            return banked + size * (min(stop, o) * (1 - args.slip / 100) / E - 1) * 100
        if size == 1.0 and h >= E * (1 + half / 100):
            banked, size = 0.5 * half, 0.5
        hi = max(hi, h)
        gained = (hi / E - 1) * 100
        if gained >= lock:
            stop = max(stop, E)
        if gained >= half:
            stop = max(stop, hi * (1 - trail / 100))
    last = tr['path'].last() if tr['path'] else tr['same']
    return banked + size * (last / E - 1) * 100


def own_stop(tr, stop, rr=2.0):
    """A stop at a price of the signal's own and a target `rr` times as far → (R, % of the entry, how)."""
    E = tr['E']
    risk = E - stop
    if risk <= 0:
        return None
    target = E + rr * risk
    for o, h, l, c, _ in tr['path']:
        if l <= stop:
            px = min(stop, o) * (1 - args.slip / 100)
            return (px - E) / risk, (px / E - 1) * 100, 'sl'
        if h >= target:
            return rr, (target / E - 1) * 100, 'tp'
    last = tr['path'].last() if tr['path'] else tr['same']
    return (last - E) / risk, (last / E - 1) * 100, 'end'


def under_line(tr, tp=10.0):
    """PULLBACK the operator's way: +tp% is the target, out at the close of a candle that closes under the line."""
    E = tr['E']
    for o, h, l, c, vw in tr['path']:
        if h >= E * (1 + tp / 100):
            return tp, 'tp'
        if vw is not None and c < vw:
            return (c / E - 1) * 100, 'sl'
    last = tr['path'].last() if tr['path'] else tr['same']
    return (last / E - 1) * 100, 'end'


HOURS = (("all day", 240, 1200), ("04:00–07:00", 240, 420), ("07:00–09:30", 420, 570), ("09:30–11:00", 570, 660),
         ("11:00–16:00", 660, 960), ("16:00–20:00", 960, 1200))
IN = lambda p: p['day'] < CUT
OUT = lambda p: p['day'] >= CUT


def first_in(events, lo, hi, want=lambda p: True):
    """One trade per ticker a day inside the hours: the first event of each ticker there that passes `want`."""
    seen, out = set(), []
    for p in events:
        if not lo <= p['t'] < hi or not want(p):
            continue
        k = (p['ticker'], p['day'])
        if k in seen:
            continue
        seen.add(k)
        out.append(p)
    return out


def stop_entry(ev):
    """The automation's entry on any signal: a buy stop --off % above its close, good for --valid candles → a trade, or None."""
    run, k = ev['path'].run, ev['path'].k
    level = ev['E'] * (1 + args.off / 100)
    for j in range(k, min(len(run), k + args.valid)):
        ko, kh, kc = run[j][1], run[j][2], run[j][4]
        if kh >= level:
            px = max(level, ko)
            if px <= level * (1 + args.gap / 100):
                return dict(ev, E=px, same=kc, path=Path(run, j + 1))
            return None
    return None


def first_filled(events, lo, hi, want=lambda p: True):
    """One trade per ticker a day inside the hours, with the buy stop: the first signal there that fills."""
    seen, out = set(), []
    for p in events:
        if not lo <= p['t'] < hi or not want(p):
            continue
        k = (p['ticker'], p['day'])
        if k in seen:
            continue
        trade = stop_entry(p)
        if trade is not None:
            seen.add(k)
            out.append(trade)
    return out


def rate(trades, tp, sl):
    if not trades:
        return None
    res = [bracket(t, tp, sl) for t in trades]
    return 100 * sum(r[1] == 'tp' for r in res) / len(res), statistics.fmean(r[0] for r in res)


def halves(trades, tp=20, sl=10):
    a, b = rate([t for t in trades if IN(t)], tp, sl), rate([t for t in trades if OUT(t)], tp, sl)
    f = lambda r, n: f"{r[0]:>3.0f}% {r[1]:>+6.2f}% ({n:>3})" if r else f"{'—':>18}"
    return f"{f(a, sum(1 for t in trades if IN(t)))} / {f(b, sum(1 for t in trades if OUT(t)))}"


def line1(label, trades):
    if not trades:
        return f"  {label:<34}{0:>5}"
    a, b = rate(trades, 20, 10), rate(trades, 10, 5)
    bl = [built(t) for t in trades]
    return (f"  {label:<34}{len(trades):>5} {len(trades) / len(DAYS):>5.1f} | {a[0]:>5.0f}% {a[1]:>+7.2f}% | {b[0]:>5.0f}% {b[1]:>+7.2f}% | "
            f"{statistics.fmean(bl):>+7.2f}% {statistics.median(bl):>+7.1f}% | {halves(trades)}")


print(f"{len(DAYS)} days ({DAYS[0]} → {DAYS[-1]}; {N_IN} before {CUT}, {N_OUT} from it). Alerts priced ${args.minprice:g} and over on a stock up {args.gain:g}%+: "
      f"{sum(p['yellow'] for p in POPS):,} yellow POPs ({sum(p['yellow'] and p['filled'] for p in POPS):,} filled by the buy stop +{args.off:g}%), "
      f"{len(POPS):,} POPs of any colour, {len(BACKS):,} BACKs, {len(PULLS):,} PULLBACKs on the session line.")

# ------------------------------------------------------------------ 1: the three signals by the hour
print("\n1) The three signals under one test, by the hour of the alert (New York). One trade per ticker a day inside the hours.")
print(f"  {'':<34}{'':>5} {'':>5} | {'+20% / −10%':^15} | {'+10% / −5%':^15} | {'as built':^16} | +20 / −10 by half: TP first, average (trades)")
print(f"  {'':<34}{'n':>5} {'a day':>5} | {'TP 1st':>6} {'avg':>8} | {'TP 1st':>6} {'avg':>8} | {'avg':>8} {'median':>8} |")
SIGNALS = [
    ("POP yellow, buy stop +5%", POPS, lambda p: p['yellow'] and p['filled'], None),
    ("POP yellow, at the alert's price", POPS, lambda p: p['yellow'], 'at_alert'),
    ("BACK, at its price", BACKS, lambda p: True, None),
    ("BACK, buy stop +5%", BACKS, lambda p: True, 'stop'),
    ("BACK after a yellow POP, at its price", BACKS, lambda p: p['after_yellow'], None),
    ("BACK after a yellow POP, buy stop", BACKS, lambda p: p['after_yellow'], 'stop'),
    ("PULLBACK, at its price", PULLS, lambda p: True, None),
    ("PULLBACK, buy stop +5%", PULLS, lambda p: True, 'stop'),
    ("PULLBACK first touch, at its price", PULLS, lambda p: p['touch'] == 1, None),
    ("PULLBACK touch 2+, at its price", PULLS, lambda p: p['touch'] >= 2, None),
]
for name, lo, hi in HOURS:
    print(f"  {name}")
    for label, events, want, alt in SIGNALS:
        if alt == 'stop':
            trades = first_filled(events, lo, hi, want)
        else:
            trades = first_in(events, lo, hi, want)
            if alt:
                trades = [dict(t[alt], day=t['day']) for t in trades]
        print(line1("  " + label, trades))

# ------------------------------------------------------------------ 2: stops of their own
print("\n2) BACK and PULLBACK with stops of their own, by the hour (one trade per ticker a day inside the hours)")
print("   BACK: the alert's stop (a tick under the pullback's low), target twice as far. PULLBACK: target +10%, out at a close under the line.")
print(f"  {'':<14}| {'BACK':^52} | {'PULLBACK':^40}")
print(f"  {'':<14}| {'n':>4} {'target 1st':>10} {'avg R':>7} {'avg %':>7} {'stop is':>8} {'by half: avg R':>14} | {'n':>4} {'+10% 1st':>9} {'avg %':>7} {'by half: avg %':>16}")
for name, lo, hi in HOURS:
    bk = [(t, own_stop(t, t['stop'])) for t in first_in(BACKS, lo, hi)]
    bk = [(t, r) for t, r in bk if r is not None]
    pb = [(t, under_line(t)) for t in first_in(PULLS, lo, hi)] if HAVE_VWAP else []
    cell_b = f"{0:>4}{'':<48}"
    if bk:
        h1, h2 = [r[0] for t, r in bk if IN(t)], [r[0] for t, r in bk if OUT(t)]
        cell_b = (f"{len(bk):>4} {100 * sum(r[2] == 'tp' for _, r in bk) / len(bk):>9.0f}% {statistics.fmean(r[0] for _, r in bk):>+7.2f} "
                  f"{statistics.fmean(r[1] for _, r in bk):>+6.2f}% {statistics.median((t['E'] - t['stop']) / t['E'] * 100 for t, _ in bk):>6.1f}% "
                  f"{(statistics.fmean(h1) if h1 else float('nan')):>+6.2f} / {(statistics.fmean(h2) if h2 else float('nan')):>+5.2f}")
    cell_p = f"{0:>4}"
    if pb:
        h1, h2 = [r[0] for t, r in pb if IN(t)], [r[0] for t, r in pb if OUT(t)]
        cell_p = (f"{len(pb):>4} {100 * sum(r[1] == 'tp' for _, r in pb) / len(pb):>8.0f}% {statistics.fmean(r[0] for _, r in pb):>+6.2f}% "
                  f"{(statistics.fmean(h1) if h1 else float('nan')):>+6.2f}% / {(statistics.fmean(h2) if h2 else float('nan')):>+6.2f}%")
    print(f"  {name:<14}| {cell_b:<52} | {cell_p}")

# ------------------------------------------------------------------ 3, 4: the POP by what is known at the alert
CUTS = [
    ("the alert's price", 'price', [1, 3], ["under $1", "$1 to $3", "$3 and over"]),
    ("the day's gain at the alert", 'chg', [30, 60], ["under +30%", "+30% to +60%", "+60% and over"]),
    ("float", 'flt', [5, 15], ["under 5M", "5M to 15M", "15M and over"]),
    ("the dashboard's RVol 1m", 'rv1', [3000, 12000], ["under 3,000%", "3,000% to 12,000%", "12,000% and over"]),
    ("the POP's volume reading", 'volx', [20, 50], ["under 20×", "20× to 50×", "50× and over"]),
    ("minutes on our screen today", 'age', [30, 120], ["under 30", "30 to 120", "120 and over"]),
    ("under the day's high", 'off_high', [2, 10], ["within 2%", "2% to 10% under", "10% and more under"]),
    ("which POP of the ticker's day", 'pop_n', [2, 3], ["the first", "the second", "the third or later"]),
    ("$ traded in the POP's 3 candles", 'dollar', [100_000, 500_000], ["under $100k", "$100k to $500k", "$500k and over"]),
    ("above the session VWAP", 'vw_pct', [5, 20], ["under 5% (or below it)", "5% to 20%", "20% and over"]),
    ("the run above the basis at the POP", 'ran', [12, 18], ["10% to 12%", "12% to 18%", "18% and over"]),
]


def group_of(value, edges):
    if value is None:
        return None
    for k, e in enumerate(edges):
        if value < e:
            return k
    return len(edges)


def conditions(title, want):
    day_trades = first_in(POPS, 240, 1200, want)
    open_trades = first_in(POPS, 570, 660, want)
    base, base_open = rate(day_trades, 20, 10), rate(open_trades, 20, 10)
    print(f"\n{title}")
    print(f"   All day: {len(day_trades)} trades, take-profit first {base[0]:.0f}%, average {base[1]:+.2f}%. "
          f"09:30–11:00: {len(open_trades)} trades, {base_open[0]:.0f}%, {base_open[1]:+.2f}%. (+20% / −10%, one trade per ticker a day in the hours.)")
    print(f"  {'':<38}| {'all day, by half: TP first, average (trades)':^46} | {'all day':^20} | {'09:30–11:00':^20}")
    print(f"  {'':<38}| {'':^46} | {'n':>4} {'TP 1st':>6} {'avg':>8} | {'n':>4} {'TP 1st':>6} {'avg':>8}")
    for label, field, edges, names in CUTS:
        if all(p[field] is None for p in day_trades):
            continue
        print(f"  {label}")
        for k, gname in enumerate(names):
            part = [p for p in day_trades if group_of(p[field], edges) == k]
            part_open = [p for p in open_trades if group_of(p[field], edges) == k]
            a, b = rate(part, 20, 10), rate(part_open, 20, 10)
            ca = f"{len(part):>4} {a[0]:>5.0f}% {a[1]:>+7.2f}%" if a else f"{0:>4}{'':<16}"
            cb = f"{len(part_open):>4} {b[0]:>5.0f}% {b[1]:>+7.2f}%" if b else f"{0:>4}{'':<16}"
            print(f"    {gname:<36}| {halves(part):<46} | {ca} | {cb}")


conditions("3) The yellow POP's trades (buy stop +5%) by what is known at the alert", lambda p: p['yellow'] and p['filled'])
conditions("4) The same over every POP, gray ones included (a bigger sample; the volume reading is then any)", lambda p: p['filled'])

# ------------------------------------------------------------------ 5: the two conditions that held, alone and together
# Read off tables 3 and 4: the stock's RVol 1m and the size of the pop are the two that sort the
# trades the same way in both halves and in both samples. Alone, together, and what they leave out.
print("\n5) The two conditions that hold in both halves of tables 3 and 4, alone and together (yellow POPs, buy stop +5%, +20% / −10%)")
RV_MIN, RAN_MIN = 12000, 12
has_rv = lambda p: p['rv1'] is not None and p['rv1'] >= RV_MIN
has_ran = lambda p: p['ran'] >= RAN_MIN
PICKS = [("every yellow POP", lambda p: True),
         (f"RVol 1m {RV_MIN:,}% and over", has_rv),
         ("  …the rest", lambda p: not has_rv(p)),
         (f"the pop {RAN_MIN}% and more above its basis", has_ran),
         ("  …the rest", lambda p: not has_ran(p)),
         ("both", lambda p: has_rv(p) and has_ran(p)),
         ("  …the rest", lambda p: not (has_rv(p) and has_ran(p)))]
print(f"  {'':<40}| {'all day':^74} | {'09:30–11:00':^74}")
sub = f"{'n':>4} {'TP 1st':>6} {'avg':>8} {'built':>8}   by half: TP first, average (trades)"
print(f"  {'':<40}| {sub:<74} | {sub:<74}")
for label, pick in PICKS:
    cells = []
    for lo, hi in ((240, 1200), (570, 660)):
        trades = first_in(POPS, lo, hi, lambda p: p['yellow'] and p['filled'] and pick(p))
        a = rate(trades, 20, 10)
        cells.append(f"{len(trades):>4} {a[0]:>5.0f}% {a[1]:>+7.2f}% {statistics.fmean(built(t) for t in trades):>+7.2f}%   {halves(trades)}" if a else f"{0:>4}")
    print(f"  {label:<40}| {cells[0]:<74} | {cells[1]:<74}")
