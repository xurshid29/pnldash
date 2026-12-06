"""The first white line of a stock's day on the WHOLE watchlist: the stocks that did not pop too.

first_line_study.py can judge a first line only after the stock's first POP alert, because the helper saves candles
of the stocks that popped: a first line BEFORE the POP is, in those files, a line in a stock known to move (its cut B:
far ahead, and no result). The operator's idea is that first breakout ("enter only for the breakout of the 1st white
line for the session, only if the ticker's volume data is high"), so this study takes the stocks from a list made with
nothing of the day in it:

  the stocks     the TradingView watchlist as GET /api/tv/watchlist builds it, as of the night before each day: every
                 name that was up 30% or more on the Momentum screen in the 90 days before, or 20% in the 5 days before
                 (`--days`: ticker, New York day, max change; `select ticker, et_date, max_chg from screener_ticker_days
                 where et_date >= '2026-08-25' and max_chg >= 20`, as CSV). The names that join the screen during the day
                 are left out, as they are from a list downloaded overnight.
  the candles    Yahoo's one-minute candles (`--cache`, fetched with `--fetch`), from the Friday before for the band's
                 first values. Yahoo has NO volume before 09:30 and after 16:00 New York, so every volume reading
                 here is of regular hours only, and the session VWAP the rule looks at starts at 09:30.
  the gate       the script's gainer filter as it stands when the line appears: the day's high 10% or more over the
                 prior regular close.
  the first line the day's first line (script v59's, line_break_study.lines_of), premarket lines included.
  the buy, the exits, the control: first_line_study.py's.

Under the main row, the same buys split by whether the stock got a POP alert at any time that day (`--pops`): the first
is the kind of stock the helper's files hold, the second the kind they never held.

Usage: python3 -I -B first_line_open_study.py --days <ticker_days.csv> --cache <folder> [--fetch] [--pops real_pops.csv]
           [--from 2026-11-30] [--to 2026-12-04] [--tfs 3,10] [--overs 0,1,3] [--hard]
"""
import argparse
import csv
import datetime
import glob
import json
import os
import random
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import pinesim  # noqa: E402
from bk_tf_study import aggregate, ET  # noqa: E402
from first_line_study import EXITS, STOP, MINUTE, cell, thirds, money  # noqa: E402
from line_break_study import lines_of, run  # noqa: E402

GAIN_MIN = 10.0                                               # the script's gainer filter
WARM = 3                                                      # calendar days before the first day, for the band
HALF = {datetime.date(2026, 11, 27)}                          # the market closed at 13:00 New York


def fetch(tk, a, b, folder):
    """Yahoo's 1m candles of [a, b) → [[t, o, h, l, c, v]], cached; None when the request failed (not cached)."""
    out = os.path.join(folder, f'{tk}_{a:%Y%m%d}_{b:%Y%m%d}.json')
    if os.path.exists(out):
        return json.load(open(out))
    url = (f'https://query1.finance.yahoo.com/v8/finance/chart/{tk.replace(".", "-")}?interval=1m'
           f'&period1={int(a.timestamp())}&period2={int(b.timestamp())}&includePrePost=true')
    bars = None
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
            res = json.load(urllib.request.urlopen(req, timeout=20))['chart']['result'][0]
            q = res['indicators']['quote'][0]
            bars = [[t, o, h, l, c, v or 0] for t, o, h, l, c, v in zip(res.get('timestamp') or [], q['open'], q['high'], q['low'], q['close'], q['volume'])
                    if None not in (o, h, l, c)]
            break
        except urllib.error.HTTPError as e:
            if e.code in (404, 422):
                bars = []
                break
            if e.code == 429:
                time.sleep(20)
        except Exception:
            pass
        time.sleep(2 * (attempt + 1))
    if bars is None:
        return None
    json.dump(bars, open(out, 'w'))
    time.sleep(0.4)
    return bars


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--days', required=True)
    ap.add_argument('--cache', required=True)
    ap.add_argument('--fetch', action='store_true')
    ap.add_argument('--pops')
    ap.add_argument('--tws', help="the helper's candles folder: first_line_study's cut A on its own stock-days, from Yahoo's candles")
    ap.add_argument('--from', dest='first', default='2026-11-30')
    ap.add_argument('--to', dest='last', default='2026-12-04')
    ap.add_argument('--tfs', default='3,10')
    ap.add_argument('--overs', default='0,1,3')
    ap.add_argument('--hard', action='store_true')
    args = ap.parse_args()
    overs = [float(x) for x in args.overs.split(',')]
    first, last = datetime.date.fromisoformat(args.first), datetime.date.fromisoformat(args.last)
    days = [first + datetime.timedelta(days=i) for i in range((last - first).days + 1) if (first + datetime.timedelta(days=i)).weekday() < 5]
    hist = [(tk, datetime.date.fromisoformat(d), float(c)) for tk, d, c in csv.reader(open(args.days))]
    uni = {D: {tk for tk, d, c in hist if (D - datetime.timedelta(days=90) <= d < D and c >= 30) or (D - datetime.timedelta(days=5) <= d < D and c >= 20)}
           for D in days}
    names = sorted(set().union(*uni.values()))
    a = datetime.datetime.combine(first - datetime.timedelta(days=WARM), datetime.time(4), ET)
    b = datetime.datetime.combine(last, datetime.time(20, 1), ET)
    os.makedirs(args.cache, exist_ok=True)
    if args.fetch:
        failed = 0
        for n, tk in enumerate(names):
            if fetch(tk, a, b, args.cache) is None:
                failed += 1
            if n % 100 == 99:
                print(f"  {n + 1} of {len(names)} asked, {failed} failed", flush=True)
        print(f"fetched: {len(names)} stocks, {failed} failed")
        return

    popped, first_pop = set(), {}
    files = {(os.path.basename(f)[:-5], datetime.date.fromisoformat(os.path.basename(os.path.dirname(f)))) for f in glob.glob(os.path.join(args.tws, '*', '*.json'))} if args.tws else None
    if args.pops:
        for tk, ts, _tf, weak, _price in csv.reader(open(args.pops)):
            t = datetime.datetime.fromtimestamp(int(ts), ET)
            popped.add((tk, t.date()))
            if (weak != 'true' or t.date() >= datetime.date(2026, 12, 2)) and (files is None or (tk, t.date()) in files):   # first_line_study's own rule
                first_pop[(tk, t.date())] = min(t, first_pop.get((tk, t.date()), t))
    candles = {}
    for tk in names:
        f = os.path.join(args.cache, f'{tk}_{a:%Y%m%d}_{b:%Y%m%d}.json')
        if os.path.exists(f):
            candles[tk] = [dict(t=datetime.datetime.fromtimestamp(c[0], ET), o=c[1], h=c[2], l=c[3], c=c[4], v=float(c[5])) for c in json.load(open(f))]
    print(f"the night-before watchlist, {days[0]} → {days[-1]}: {' / '.join(str(len(uni[D])) for D in days)} stocks a day, {len(names)} in all, "
          f"{sum(1 for v in candles.values() if v)} with Yahoo candles; $300 a trade, net after commissions"
          f"{'; HARD COUNT: the buy minute counts against the trade' if args.hard else ''}")
    regular = lambda r: 570 <= r['t'].hour * 60 + r['t'].minute < (780 if r['t'].date() in HALF else 960)
    head = ''.join(f"   {w:^37}" for _, w in EXITS) + '\n' + ' ' * 62 + ''.join(f"   {'buys  win     net  less 2 a trade days':<37}" for _ in EXITS)

    for tf in [int(x) for x in args.tfs.split(',')]:
        rng = random.Random(7)
        got, n_traded, n_gainer, n_line = {}, 0, 0, 0

        def add(row, over, k, trs, **more):
            got.setdefault((row, over, k), []).extend(dict(t, **more) for t in trs)
        for D in days:
            for tk in sorted(uni[D]):
                rows = [r for r in candles.get(tk, ()) if r['t'].date() <= D]
                one_day = [r for r in rows if r['t'].date() == D]
                before = [r for r in rows if r['t'].date() < D and regular(r)]
                if len(one_day) < 30 or not before:
                    continue
                n_traded += 1
                yday = before[-1]['t'].date()
                pc = before[-1]['c']
                yvol = sum(r['v'] for r in before if r['t'].date() == yday)
                end = one_day[-1]['t'] + MINUTE
                lines = [ln for ln in lines_of(pinesim.with_session_vwap(aggregate(rows, tf)), tf) if ln['at'].date() == D]
                if max(r['h'] for r in one_day) / pc - 1 >= GAIN_MIN / 100:
                    n_gainer += 1
                if not lines:
                    continue
                idx = {r['t']: i for i, r in enumerate(one_day)}

                def ctx(ln):
                    upto = [r for r in one_day if r['t'] < ln['at']]
                    hi = max((r['h'] for r in upto), default=ln['level'])
                    m = ln['at'].hour * 60 + ln['at'].minute
                    return dict(tk=tk, day=D, at=ln['at'], level=ln['level'], usd_big=ln['vmax'] * ln['level'],
                                usd_day=sum(r['v'] * r['c'] for r in upto), rvol=sum(r['v'] for r in upto) / yvol if yvol > 0 else None,
                                gain=(ln['level'] / pc - 1) * 100, high_gain=(hi / pc - 1) * 100, pop=(tk, D) in popped,
                                part='pre' if m <= 570 else 'regular' if m <= 960 else 'after')

                def usd10(t):
                    i = idx[t['t']]
                    ten = one_day[max(0, i - 10):i]
                    return sum(r['v'] * r['c'] for r in ten) / len(ten) if ten else None

                def one(ln, nxt, over, ex):
                    until = min(x for x in (ln['off'], nxt['at'] if nxt else None, end) if x is not None)
                    return run(one_day, [ln], over, STOP, ex, ln['at'], until, tf=tf, hard=args.hard)[:1]
                ln = lines[0]
                c = ctx(ln)
                nxt = lines[1] if len(lines) > 1 else None
                for over in overs:
                    for k, (ex, _) in enumerate(EXITS):
                        add('U', over, k, [dict(t, **c, usd10=usd10(t)) for t in one(ln, nxt, over, ex)])
                if c['high_gain'] >= GAIN_MIN:
                    n_line += 1
                    ok = [i for i, r in enumerate(one_day) if r['t'] >= ln['at'] and r['o'] >= 0.5]
                    for i in rng.sample(ok, min(3, len(ok))) if ok else []:
                        for k, (ex, _) in enumerate(EXITS):
                            add('control', None, k, run(one_day, [], 0, STOP, ex, ln['at'], end, entries=[i], tf=tf, hard=args.hard), tk=tk, day=D, pop=c['pop'])
                seen = first_pop.get((tk, D))                    # first_line_study's cut A, on Yahoo's candles: the two sources side by side
                after = [x for x in lines if seen is not None and x['at'] >= seen]
                if after:
                    c2 = ctx(after[0])
                    nxt = after[1] if len(after) > 1 else None
                    for over in overs:
                        for k, (ex, _) in enumerate(EXITS):
                            add('A', over, k, [dict(t, **c2) for t in one(after[0], nxt, over, ex)])

        print(f"\n{'=' * 30} {tf}-MINUTE CANDLES: {n_traded} stock-days traded, {n_gainer} of them up {GAIN_MIN:g}%+ at some time; "
              f"{n_line} have a first line with the stock a gainer as it appears")

        def table(rows, over):
            print(f"  {'':<60}{head}")
            for label, key, want in rows:
                if key == 'none':
                    print(f"  {label}")
                    continue
                print(f"  {label:<60}" + ''.join('   ' + cell([t for t in got.get((key, over if key != 'control' else None, k), []) if want(t)], days) for k in range(len(EXITS))))
        for over in overs:
            gate = lambda t: t['high_gain'] >= GAIN_MIN
            u = [t for t in got.get(('U', over, 0), []) if gate(t)]
            print(f"\n1. THE DAY'S FIRST LINE ON THE WHOLE WATCHLIST: a buy stop {over:g}% over the line")
            rows = [("NO GATE: the day's first line in every stock of the list", 'U', lambda t: True),
                    ("   …that got a POP alert that day (the files' kind)", 'U', lambda t: t['pop']),
                    ("   …that got none (the kind the files never held)", 'U', lambda t: not t['pop']),
                    ("THE GAINER GATE: the stock up 10%+ as the line appears", 'U', gate),
                    ("   …that got a POP alert that day (the files' kind)", 'U', lambda t: gate(t) and t['pop']),
                    ("   …that got none (the kind the files never held)", 'U', lambda t: gate(t) and not t['pop']),
                    ("   the control: random minutes after that line", 'control', lambda t: True),
                    ("   …in the stocks with no POP alert", 'control', lambda t: not t['pop']),
                    ("gated, the line drawn before 09:30 New York (no volume known)", 'U', lambda t: gate(t) and t['part'] == 'pre'),
                    ("   09:30-16:00", 'U', lambda t: gate(t) and t['part'] == 'regular'),
                    ("   after 16:00 (the script sends no BRK then)", 'U', lambda t: gate(t) and t['part'] == 'after'),
                    ("gated, the line 10% to 20% over the prior close", 'U', lambda t: gate(t) and t['gain'] < 20),
                    ("   20% to 50%", 'U', lambda t: gate(t) and 20 <= t['gain'] < 50),
                    ("   50% and more", 'U', lambda t: gate(t) and t['gain'] >= 50),
                    ("first_line_study's A (after the first POP) on these candles", 'A', lambda t: True),
                    ("LINES DRAWN 09:30-16:00 ONLY (where Yahoo's candles are whole):", 'none', None),
                    ("   no gate: every stock", 'U', lambda t: t['part'] == 'regular'),
                    ("   …that got a POP alert that day", 'U', lambda t: t['part'] == 'regular' and t['pop']),
                    ("   …that got none", 'U', lambda t: t['part'] == 'regular' and not t['pop']),
                    ("   the gainer gate: every stock", 'U', lambda t: gate(t) and t['part'] == 'regular'),
                    ("   …that got a POP alert that day", 'U', lambda t: gate(t) and t['part'] == 'regular' and t['pop']),
                    ("   …that got none", 'U', lambda t: gate(t) and t['part'] == 'regular' and not t['pop']),
                    ("   gated, the stock up 20%+ as the line appears", 'U', lambda t: t['part'] == 'regular' and t['high_gain'] >= 20),
                    ("   gated, up 20%+ and $1M+ traded since 09:30", 'U', lambda t: t['part'] == 'regular' and t['high_gain'] >= 20 and t['usd_day'] >= 1e6)]
            reg = [t for t in u if t['part'] == 'regular']
            if len(reg) >= 9:
                rows.append((f"BY VOLUME, the {len(reg)} buys off lines drawn in regular hours:", 'none', None))
                for name, key in (("the push's biggest candle in dollars", 'usd_big'), ("dollars traded since 09:30 up to the line", 'usd_day'),
                                  ("shares since 09:30 against the whole day before", 'rvol'), ("dollars a minute in the 10 minutes before the buy", 'usd10')):
                    vals = [t[key] for t in reg if t[key] is not None]
                    if len(vals) < 9:
                        continue
                    lo, hi = thirds(vals)
                    fmt = (lambda x: f"{x:.1f}x") if key == 'rvol' else money
                    rows += [(f"{name}:", 'none', None),
                             (f"   the lowest third (under {fmt(lo)})", 'U', lambda t, key=key, lo=lo: gate(t) and t['part'] == 'regular' and t[key] is not None and t[key] < lo),
                             ("   the middle third", 'U', lambda t, key=key, lo=lo, hi=hi: gate(t) and t['part'] == 'regular' and t[key] is not None and lo <= t[key] < hi),
                             (f"   the highest third ({fmt(hi)} and more)", 'U', lambda t, key=key, hi=hi: gate(t) and t['part'] == 'regular' and t[key] is not None and t[key] >= hi)]
                for name, key, levels in (("dollars traded since 09:30 up to the line", 'usd_day', (1e6, 5e6, 2e7)), ("shares since 09:30 against the whole day before", 'rvol', (1, 3, 10))):
                    rows.append((f"{name}, at fixed marks:", 'none', None))
                    for lv in levels:
                        fmt = (lambda x: f"{x:g}x") if key == 'rvol' else money
                        rows.append((f"   {fmt(lv)} and more", 'U', lambda t, key=key, lv=lv: gate(t) and t['part'] == 'regular' and t[key] is not None and t[key] >= lv))
            table(rows, over)


if __name__ == '__main__':
    main()
