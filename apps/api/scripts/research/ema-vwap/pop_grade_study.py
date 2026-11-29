"""Does the stock's Momentum grade pick the POPs worth buying? (2026-11-29)

The operator, the day after the POP automation was built: "I think we need to improve our
backtesting/measurement, with choosing the suitable stocks (maybe A and A+ stocks), not every
momentum ones". Every POP study so far took every name on the Momentum screen. This one gives
each POP the grade (A+ … D) its stock had on the dashboard at the alert and asks whether the
better grades are the better trades.

Data     the rows export (as pop_entry_study.py: Momentum rows → 1m bars from ~20-second
         snapshots, runs split where a name is off our screen for over 3 minutes) joined by
         (ticker, ts) to export-grades.sql: the letter and score every Momentum row was stored
         with, which exists since 2026-10-01. Days before the grade was stored are left out, so
         this is the later half of the other studies' days.
Grade    of a POP: the last one stored inside the POP candle's minute, which is what the
         dashboard showed when the alert fired (no later knowledge in it). The pop itself moves
         the grade (acceleration and a volume burst are two of its nine parts), so "before" is
         the grade three candles earlier: what the stock was before it popped.
POP      script v49's, yellow only (volume reading --volmin and over), alerts priced --minprice
         and over (the automation's floor).
Entry    the automation's: a buy stop --off % above the POP candle's close, good for --valid
         candles; filled at the level, or at the open of a candle that opens above it (not
         filled when that open is more than --gap % above the level).
Exits    "plain": take-profit +20%, stop −10%. "as built": the operator's choice of 11-28, half
         sold at +20%, the stop to the entry once +10% is gained, the other half trailing 20%
         under the high; careful order inside a candle (the stop that stood before the candle is
         asked first), and "worst" = the candle's high first, then its low.
Costs    "net" takes off IBKR's fixed commission on --amount dollars a trade ($0.005 a share,
         at least $1 and at most 1% of the order's value, per order). Nothing for the spread.
Tables   1: every yellow POP by its grade. 2: the automation's trades if it bought only some
         grades (one trade per ticker a day: the first yellow POP of the day that has the grade
         and fills). 3: the same by the grade before the pop. 4: how many of them there are by
         hour, and the trades by the hour of the alert. 5: the two halves of the days. 6: the
         letter inside 07:00–11:00 New York and outside it (the time of day is one of the
         grade's parts). 7: four equal groups by the grade's score.
Hours    with `-` in the place of the grades file the hour table (4) is printed over every day
         of the rows export, without grades.
Caution  POPs on names already on the Momentum screen only: a stock that is not on the screen
         has no grade at all, and those are most of the POPs of the automation's own hour.

Run:  python pop_grade_study.py rows.csv.gz grades.csv.gz [--off 5] [--amount 200] [--cut 2026-10-30]
      python pop_grade_study.py rows.csv.gz - --cut 2026-10-09        (the hour table, all days)
"""
import argparse, datetime, duckdb, statistics, sys

sys.dont_write_bytecode = True
ap = argparse.ArgumentParser()
ap.add_argument('rows')
ap.add_argument('grades')
ap.add_argument('--up', type=float, default=10.0)
ap.add_argument('--len', type=int, default=15)
ap.add_argument('--gain', type=float, default=10.0)
ap.add_argument('--volmin', type=float, default=10.0, help='the POP volume reading a yellow POP needs')
ap.add_argument('--minprice', type=float, default=0.5, help='alerts priced under this are left out')
ap.add_argument('--off', type=float, default=5.0, help='the buy stop, %% above the alert')
ap.add_argument('--valid', type=int, default=5, help='the buy stop is good for N candles after the POP candle')
ap.add_argument('--gap', type=float, default=1.0, help='no fill when a candle opens more than this %% above the stop level')
ap.add_argument('--sl', type=float, default=10.0)
ap.add_argument('--slip', type=float, default=1.0, help='a stop fills this %% under its level')
ap.add_argument('--amount', type=float, default=200.0)
ap.add_argument('--cut', default=None, help='the first day of the second half (default: the middle day)')
args = ap.parse_args()
MAX_GAP = 3
LADDER = ['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C', 'D']

con = duckdb.connect()
con.execute(f"create table raw as select * from read_csv_auto('{args.rows}', header=true)")
NO_GRADES = args.grades == '-'      # every day of the rows, no grade: for the hour tables over the whole export
if NO_GRADES:
    con.execute("create table gr as select ticker, ts, cast(null as varchar) as grade, cast(null as double) as score from raw where false")
else:
    con.execute(f"create table gr as select ticker, ts, grade, try_cast(grade_score as double) as score from read_csv_auto('{args.grades}', header=true)")
HAVE = {r[0] for r in con.execute("describe raw").fetchall()}
num = lambda col: f"try_cast(r.{col} as double)" if col in HAVE else "cast(null as double)"
con.execute(f"""
create table rows_g as
select r.ticker, r.ts, try_cast(r.price as double) as price, try_cast(r.change_pct as double) as chg,
       try_cast(r.volume as double) as volume, timezone('America/New_York', to_timestamp(r.ts)) as et,
       {num('rel_vol_1min')} as rv1, g.grade, g.score
from raw r left join gr g on g.ticker = r.ticker and g.ts = r.ts
{'' if NO_GRADES else 'where r.ts >= (select min(ts) from gr) and r.ts <= (select max(ts) from gr)'}""")
# Only the days the grade was stored on (the day it shipped is a part of a day).
DAYS = [r[0] for r in con.execute(f"""
  select cast(et as date) d from rows_g where isodow(et) < 6 and hour(et) * 60 + minute(et) between 240 and 1199
  group by 1 {'' if NO_GRADES else 'having count(grade) >= 0.9 * count(*)'} order by 1""").fetchall()]
if not DAYS:
    sys.exit("no day has grades for its rows: do the two exports cover the same dates?")
con.execute("create table days as select unnest(?) as d", [DAYS])
con.execute("""
create table bars as
select ticker, cast(et as date) as day, hour(et) * 60 + minute(et) as tmin,
       arg_min(price, ts) as o, max(price) as h, min(price) as l, arg_max(price, ts) as c,
       arg_max(chg, ts) as chg, arg_max(volume, ts) as vol, max(rv1) as rv1,
       arg_max(grade, ts) filter (where grade is not null) as grade,
       arg_max(score, ts) filter (where score is not null) as score
from rows_g
where hour(et) * 60 + minute(et) between 240 and 1199 and cast(et as date) in (select d from days)
group by all""")
CUT = datetime.date.fromisoformat(args.cut) if args.cut else DAYS[len(DAYS) // 2]
SHARE = dict(con.execute("select grade, count(*) from rows_g where grade is not null and cast(et as date) in (select d from days) group by 1").fetchall())
ROWS_N = sum(SHARE.values())

POPS = []           # every yellow POP at or over the floor, in the order ticker, day, time


def do_run(ticker, day, run):
    n = len(run)
    if n < args.len + 2:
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
        if chg is None or chg < args.gain or i + 2 >= n:
            continue
        prev = bv[i - 22:i - 2] if i >= 23 else None
        m = sum(prev) / 20 if prev else None
        top3 = max(bv[i - 2:i + 1])
        rv = (top3 / m if m > 0 else (999.0 if top3 > 0 else None)) if m is not None else None
        if rv is None or rv < args.volmin or c < args.minprice:
            continue
        level, fill = c * (1 + args.off / 100), None
        for k in range(i + 1, min(n, i + args.valid + 1)):
            ko, kh, kc = run[k][1], run[k][2], run[k][4]
            if kh >= level:
                px = max(level, ko)
                if px <= level * (1 + args.gap / 100):
                    fill = (k, px, kc)
                break
        pop = dict(ticker=ticker, day=day, t=t, alert=c, grade=run[i][8], score=run[i][9], before=run[i - 3][8], filled=fill is not None)
        if fill is not None:
            j, px, same = fill
            pop.update(E=px, same=same, path=[(run[k][1], run[k][2], run[k][3], run[k][4]) for k in range(j + 1, n)])
        POPS.append(pop)


cur = con.execute("select ticker, day, tmin, o, h, l, c, chg, vol, rv1, grade, score from bars order by ticker, day, tmin")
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


def play(tr, tp=None, lock=(), trail=None, half=None, hard=False):
    """One trade under one exit rule → (result in % of the entry, how it ended, [fractions sold]). As pop_exit_study.py's."""
    E, sl = tr['E'], args.sl
    stop = E * (1 - sl / 100)
    if tr['same'] <= stop:
        return -sl - args.slip, 'stop', [1.0]
    hi, size, banked, sold = E, 1.0, 0.0, []
    for o, h, l, c in tr['path']:
        if l <= stop:
            px = min(stop, o) * (1 - args.slip / 100)
            return banked + size * (px / E - 1) * 100, ('stop' if stop < E * 0.9999 else 'moved stop'), sold + [size]
        if half is not None and size == 1.0 and h >= E * (1 + half / 100):
            banked, size = 0.5 * half, 0.5
            sold.append(0.5)
        if tp is not None and h >= E * (1 + tp / 100):
            return banked + size * tp, 'take-profit', sold + [size]
        hi = max(hi, h)
        gained = (hi / E - 1) * 100
        before = stop
        for at, to in lock:
            if gained >= at:
                stop = max(stop, E * (1 + to / 100))
        if trail is not None and gained >= trail[0]:
            stop = max(stop, hi * (1 - trail[1] / 100))
        if hard and stop > before and l <= stop:
            px = stop * (1 - args.slip / 100)
            return banked + size * (px / E - 1) * 100, ('stop' if stop < E * 0.9999 else 'moved stop'), sold + [size]
    last = tr['path'][-1][3] if tr['path'] else tr['same']
    return banked + size * (last / E - 1) * 100, 'end', sold + [size]


def commission_pct(E, sells):
    def one(value):
        return min(max(1.0, 0.005 * value / E), 0.01 * value) if value > 0 else 0.0
    return 100 * (one(args.amount) + sum(one(args.amount * f) for f in sells)) / args.amount


PLAIN = dict(tp=20)
BUILT = dict(half=20, lock=[(10, 0)], trail=(20, 20))


def measure(trades):
    """The plain bracket and the rule as built over a list of filled trades."""
    if not trades:
        return None
    plain = [play(t, **PLAIN) for t in trades]
    built = [play(t, **BUILT) for t in trades]
    worst = [play(t, hard=True, **BUILT)[0] for t in trades]
    pct = [r[0] for r in built]
    net = [r[0] - commission_pct(t['E'], r[2]) for t, r in zip(trades, built)]
    top = sorted(pct, reverse=True)
    return dict(n=len(trades), tp=100 * sum(r[1] == 'take-profit' for r in plain) / len(plain),
                sl=100 * sum(r[1] == 'stop' for r in plain) / len(plain), plain=statistics.fmean(r[0] for r in plain),
                avg=statistics.fmean(pct), med=statistics.median(pct), win=100 * sum(p > 0 for p in pct) / len(pct),
                net=statistics.fmean(net), worst=statistics.fmean(worst),
                no1=statistics.fmean(top[1:]) if len(top) > 1 else float('nan'),
                no3=statistics.fmean(top[3:]) if len(top) > 3 else float('nan'))


HEAD = (f"{'trades':>6} | {'TP 1st':>6} {'SL 1st':>6} {'avg':>7} | {'avg':>7} {'median':>7} {'win':>5} {'net':>7} {'net $':>7} "
        f"{'worst':>7} {'no best 1':>9} {'no best 3':>9}")


def cell(m):
    if m is None:
        return f"{0:>6} |"
    return (f"{m['n']:>6} | {m['tp']:>5.0f}% {m['sl']:>5.0f}% {m['plain']:>+6.2f}% | {m['avg']:>+6.2f}% {m['med']:>+6.1f}% {m['win']:>4.0f}% "
            f"{m['net']:>+6.2f}% {args.amount * m['net'] / 100:>+6.2f}$ {m['worst']:>+6.2f}% {m['no1']:>+8.2f}% {m['no3']:>+8.2f}%")


def one_a_day(pops, want):
    """The automation's trades if it bought only POPs that pass `want`: the first of a ticker's day that passes and fills."""
    seen, out = set(), []
    for p in pops:
        k = (p['ticker'], p['day'])
        if k in seen or not want(p) or not p['filled']:
            continue
        seen.add(k)
        out.append(p)
    return out


def groups(field):
    g = lambda p: p[field]
    rank = lambda p: LADDER.index(g(p)) if g(p) in LADDER else 99
    return ([("every yellow POP", lambda p: True)]
            + [(letter, (lambda p, letter=letter: g(p) == letter)) for letter in LADDER]
            + [("no grade stored", lambda p: g(p) is None),
               ("A+ and A", lambda p: rank(p) <= 1),
               ("A+, A and A-", lambda p: rank(p) <= 2),
               ("B+ and better", lambda p: rank(p) <= 3),
               ("B+", lambda p: rank(p) == 3),
               ("B and lower", lambda p: 4 <= rank(p) <= 7)])


IN = lambda p: p['day'] < CUT
OUT = lambda p: p['day'] >= CUT
n_days = len(DAYS)
print(f"{'Days' if NO_GRADES else 'Days with stored grades'}: {n_days} ({DAYS[0]} → {DAYS[-1]}); halves split at {CUT}. Yellow POPs priced ${args.minprice:g} and over: {len(POPS):,}, "
      f"{sum(p['filled'] for p in POPS):,} of them filled by the buy stop +{args.off:g}%. Commission on ${args.amount:g} a trade.")
if ROWS_N:
    print("Share of all graded Momentum rows by letter (how rare each grade is on the screen): "
          + ', '.join(f"{g} {100 * SHARE.get(g, 0) / ROWS_N:.1f}%" for g in LADDER))
print("\n(plain = take-profit +20% / stop −10%: which came first, and the average per trade; as built = half at +20%, stop to the entry at +10%,"
      "\n the rest trailing 20%: average, median, trades that ended above the entry, net of commission, the same with the worst order inside a"
      "\n candle, and the average with its best 1 and best 3 trades taken out. All in % of the entry, per filled trade.)")

# ---------------------------------------------------------------- 1: every yellow POP by grade
print("\n1) Every yellow POP, by its stock's grade at the alert (all of a ticker's POPs of a day, not one trade a day)")
print(f"  {'grade at the alert':<20}{'POPs':>6} {'share':>6} {'filled':>7} | {'':>6}   {'plain':^21} | {'as built':^72}")
print(f"  {'':<20}{'':>6} {'':>6} {'':>7} | {HEAD}")
for label, want in groups('grade'):
    pops = [p for p in POPS if want(p)]
    if not pops:
        continue
    filled = [p for p in pops if p['filled']]
    print(f"  {label:<20}{len(pops):>6} {100 * len(pops) / len(POPS):>5.0f}% {100 * len(filled) / len(pops):>6.0f}% | {cell(measure(filled))}")

# ---------------------------------------------------------------- 2: the automation's trades under a selection
print("\n2) The automation's trades if it bought only these grades (one trade per ticker a day: the first yellow POP of the day with the grade that fills)")
print(f"  {'buys only':<20}{'a day':>6} | {HEAD}")
for label, want in groups('grade'):
    trades = one_a_day(POPS, want)
    if trades:
        print(f"  {label:<20}{len(trades) / n_days:>6.1f} | {cell(measure(trades))}")

# ---------------------------------------------------------------- 3: by the grade before the pop
print("\n3) The same, by the grade three candles before the POP candle (what the stock was before it popped)")
print(f"  {'grade before':<20}{'a day':>6} | {HEAD}")
for label, want in groups('before'):
    trades = one_a_day(POPS, want)
    if trades:
        print(f"  {label:<20}{len(trades) / n_days:>6.1f} | {cell(measure(trades))}")
moved = [(p['before'], p['grade']) for p in POPS if p['grade'] in LADDER and p['before'] in LADDER]
if moved:
    up = sum(LADDER.index(a) > LADDER.index(b) for a, b in moved)
    same = sum(a == b for a, b in moved)
    print(f"  (of {len(moved)} yellow POPs graded at both moments: the grade was higher at the alert than three candles before on {100 * up / len(moved):.0f}%, "
          f"the same on {100 * same / len(moved):.0f}%)")

# ---------------------------------------------------------------- 4: by hour
print("\n4) When they come (New York time): yellow POPs and, in brackets, the automation's trades under the selection")
HOURS = (("04:00–05:00", 240, 300), ("05:00–07:00", 300, 420), ("07:00–09:30", 420, 570), ("09:30–11:00", 570, 660), ("11:00–16:00", 660, 960), ("16:00–20:00", 960, 1200))
PICK = [g for g in groups('grade') if g[0] in ("every yellow POP", "A+ and A", "A+, A and A-", "B+ and better", "B and lower", "no grade stored")]
print(f"  {'':<20}" + ''.join(f"{name:>18}" for name, _, _ in HOURS))
for label, want in PICK:
    trades = one_a_day(POPS, want)
    cells = []
    for _, lo, hi in HOURS:
        cells.append(f"{sum(1 for p in POPS if want(p) and lo <= p['t'] < hi):>10} ({sum(1 for p in trades if lo <= p['t'] < hi):>3})  ")
    print(f"  {label:<20}" + ''.join(cells))
def hour_cell(m):
    if m is None:
        return f"{0:>4}{'':<40}"
    return f"{m['n']:>4} {m['tp']:>5.0f}% {m['plain']:>+8.2f}% {m['avg']:>+8.2f}% {m['med']:>+6.1f}% {m['no1']:>+8.2f}%"


print("  …and the automation's trades of every grade by the hour of the alert, all days and the two halves")
print("    (trades, take-profit first and the average of the plain bracket; the average, the median and the average without its best trade as built)")
hsub = f"{'n':>4} {'TP 1st':>6} {'plain':>9} {'built':>9} {'median':>7} {'no best1':>9}"
print(f"    {'':<13}| {'all days':^49} | {'first half':^49} | {'second half':^49}")
print(f"    {'':<13}| {hsub:<49} | {hsub:<49} | {hsub:<49}")
ALL_TRADES = one_a_day(POPS, lambda p: True)
for name, lo, hi in HOURS + (("07:00–11:00", 420, 660), ("the rest", None, None)):
    inside = (lambda p: lo <= p['t'] < hi) if lo is not None else (lambda p: not 420 <= p['t'] < 660)
    part = [p for p in ALL_TRADES if inside(p)]
    print(f"    {name:<13}| {hour_cell(measure(part)):<49} | {hour_cell(measure([p for p in part if IN(p)])):<49} | {hour_cell(measure([p for p in part if OUT(p)])):<49}")
if NO_GRADES:
    sys.exit(0)

# ---------------------------------------------------------------- 5: the two halves
print(f"\n5) The two halves of the days (before {CUT} / from it): the automation's trades under a selection")
print(f"  {'buys only':<20}| {'first half':^58} | {'second half':^58}")
sub = f"{'trades':>6} {'TP 1st':>7} {'plain avg':>10} {'built avg':>10} {'median':>7} {'no best 1':>10}"
print(f"  {'':<20}| {sub:<58} | {sub:<58}")


def half_cell(m):
    if m is None:
        return f"{0:>6}{'':<52}"
    return f"{m['n']:>6} {m['tp']:>6.0f}% {m['plain']:>+9.2f}% {m['avg']:>+9.2f}% {m['med']:>+6.1f}% {m['no1']:>+9.2f}%"


for label, want in groups('grade'):
    trades = one_a_day(POPS, want)
    if trades:
        print(f"  {label:<20}| {half_cell(measure([p for p in trades if IN(p)])):<58} | {half_cell(measure([p for p in trades if OUT(p)])):<58}")

# ---------------------------------------------------------------- 6: the grade and the clock apart
# The time of day is one of the grade's nine parts (07:00–11:00 earns the most points), so a
# better grade is partly a better hour. Inside the morning and outside it, does the letter still sort?
print("\n6) The grade inside 07:00–11:00 New York and outside it (the automation's trades of every grade, by the letter at the alert)")
print(f"  {'':<34}{'':>6} | {HEAD}")
RANK = lambda p: LADDER.index(p['grade']) if p['grade'] in LADDER else 99
for when, inside in (("07:00–11:00", lambda p: 420 <= p['t'] < 660), ("the rest of the day", lambda p: not 420 <= p['t'] < 660)):
    for label, want in (("A+", lambda p: RANK(p) == 0), ("A", lambda p: RANK(p) == 1), ("A-", lambda p: RANK(p) == 2), ("B+ and lower", lambda p: RANK(p) >= 3)):
        m = measure([p for p in ALL_TRADES if inside(p) and want(p)])
        if m:
            print(f"  {when + ', ' + label:<34}{'':>6} | {cell(m)}")

# ---------------------------------------------------------------- 7: the score, in equal groups
graded = [p for p in one_a_day(POPS, lambda p: p['score'] is not None)]
if len(graded) >= 20:
    print("\n7) The automation's trades in four equal groups by the grade's score at the alert (the number the letter is cut from)")
    graded.sort(key=lambda p: p['score'])
    q = len(graded) // 4
    print(f"  {'score':<20}{'':>6} | {HEAD}")
    for k in range(4):
        part = graded[k * q:(k + 1) * q if k < 3 else len(graded)]
        print(f"  {f'{part[0]['score']:+.2f} to {part[-1]['score']:+.2f}':<20}{'':>6} | {cell(measure(part))}")
