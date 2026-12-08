"""The TAP alerts bought when the price crosses over the TAP candle's close, under the POP plan's rules: what would it have made?

The operator, 2026-12-08: "can we also measure TAP alerts with our 5 day logs, with the same enter and exit rules, when
price crosses over the TAP's candle's close?", and then: "the green tap alerts are very few, if it's needed we should
increase current dollar amount for each trade".

TAP (script v57/v58, docs/vwap-setup.md §23) is an alert for the eyes: on one-minute candles a VWAP line (session, month
or year) has stood over the price, a candle's high comes up to it and closes under it, and the first green candle of the
pause after it, once the price has fallen 1.5% and come within 2% of the Bollinger middle, is the TAP. A TAP is weak
(gray) when the stock is under +20% on the day or traded under $20K a minute; the others are the green ones ("strong").

WHERE THE TAPS COME FROM. Real TAP alerts exist only since 12-04 (--taps, an export of tier_events), so on every day
the TAPs are the script's replica (pinesim.simulate_tap with the live settings: the line may have moved 2%, the fall
comes within 2% of the middle; one alert a 3-minute chart candle) on the helper's saved one-minute candles; the real
alerts of 12-04 and 12-07 are its check, and are also played on their own. What the replica is given:
  the candles   TWS's, 04:00-20:00 New York, the minutes with no trade left out (TWS saves an empty candle for them and
                TradingView has none: kept, they double the weak TAPs and leave the strong ones as they are; 12-07's
                files also hold the overnight session, left out too);
  the lines     the session line from the day's candles. The month and year lines need the days before: where the
                stock-day has two or more real POP / BACK alerts in --real (an export with TradingView's own mVWAP and
                yVWAP; the one at hand ends 12-04 05:39 New York) the earlier days' sums are fitted to them
                (bk_vwap_study.py's fit); otherwise the month line is built from the helper's own candles of the days
                before (as hourly candles, the script's way; Yahoo's saved daily candle for a day no file holds whole;
                data/daily/ is read as it is, nothing is fetched) and there is NO year line: built from candles it is
                5% off at the median, and a touch is judged within 0.5%. Section 1 says what that costs;
  the day       the day's change against the last regular-hours close of the day before in the files.

THE LOOK AHEAD. A candle file exists only for a stock that had a POP alert that day (a yellow one; since 12-02 a gray
one too), and it reaches three hours past the stock's last alert. So a TAP before the stock's first POP is a buy of a
stock already known to pop later. Three sets are shown, by the helper's own log of the real alerts (New York dates):
  after the first yellow POP          the stock had a yellow POP earlier that day (`auto_decision`): the set asked for;
  after the first POP, either colour  …or, from 12-02, a gray one (`auto_alert`): every TAP the files hold without a
                                      look ahead at the stock; "within 3 hours" of them = no more than three hours
                                      after the stock's latest POP or BACK alert by then, so inside the stock's own
                                      file whatever came later (a later TAP is seen only because the stock had
                                      another alert afterwards, that day or the next);
  any time                            also the TAPs before the stock's first POP: a look ahead, printed apart.
A trade still open at its file's end is valued at the last candle.

THE RULES (pop_real_scan.py's code, the plan as the helper runs it):
  the buy     a buy stop at the TAP candle's close (on the tick grid: a cent from $1, rounded up), limit 1% over it,
              good for 15 minutes from the minute after the TAP candle; a fill needs a trade at the stop's price or
              over it, and a candle that opens over the limit is no fill (also shown: the stop 1% over that close);
  the filters not weak, the close $0.50 or more, the TAP 04:00-16:00 New York, one trade a stock a day, the first five
              fills a day (also every fill);
  the exit    all at +20%, stop -10% (1% slippage), kept past +20% while over the Bollinger band's upper line (the stop
              to +10%, sold at a close under the band), the band on 2-minute candles (what the helper is being moved
              to), on 3-minute candles, and not kept at all;
  the money   $300 a trade, net after floor_study.py's commission estimate; and the same $1,500 a day in fewer, larger
              trades (3 x $500, 2 x $750, 1 x $1,500);
  two counts  as the other studies count, and the hard count (the low of the buy's own minute counts against the stop).

Usage: python3 -I -B tap_cross_study.py <the helper's logs folder> [--taps <real_taps.csv>] [--real <vwaps.csv>]
"""
import argparse
import collections
import csv
import datetime
import glob
import json
import math
import os
import statistics
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', 'vwap-setup'))
import bk_close_study as bk  # noqa: E402
import bk_vwap_study as bv  # noqa: E402
import live_start_study as ls  # noqa: E402
import pinesim  # noqa: E402
import pop_real_scan as pr  # noqa: E402
from bk_tf_study import load, ET, TZ  # noqa: E402

ONE_MIN = datetime.timedelta(minutes=1)
FILE_REACH = datetime.timedelta(hours=3)             # a candle file reaches this far past the stock's last alert
GRAY_SAVED = datetime.date(2026, 12, 2)              # from this day a gray POP's stock has its candles saved too
MIN_PRICE, GAINER = 0.5, 10.0
BUY = dict(over=0.0, wait=15, delay=0)
BUY_OVER = dict(BUY, over=1.0)
BAND2, BAND3, PLAIN = dict(pr.BASE_EXIT, tf=2), dict(pr.BASE_EXIT, tf=3), dict(pr.BASE_EXIT, keep=False)
EXITS = (('kept over the 2-minute band', BAND2), ('kept over the 3-minute band', BAND3), ('not kept: all at +20%', PLAIN))
SIZES = ((5, 300), (3, 500), (2, 750), (1, 1500))
minute_of = lambda t: t.hour * 60 + t.minute
in_session = lambda r: 240 <= minute_of(r['t']) < 1200


def cached_daily(tk):
    """Yahoo's daily candles as bk_vwap_study.daily saved them, by New York date → (h, l, c, v); never fetched here."""
    path = os.path.join(bv.DAILY, f'{tk}.json')
    if not os.path.exists(path):
        return {}
    return {datetime.date.fromisoformat(k): tuple(v) for k, v in json.load(open(path)).items()}


def hour_of(t):
    """TradingView's hourly candle of a minute, extended hours on: 04:00 … 09:00 (half an hour), 09:30 … 15:30, 16:00 …"""
    m = minute_of(t)
    return m // 60 if m < 570 else (100 + (m - 570) // 60 if m < 960 else 200 + (m - 960) // 60)


def hourly_sums(rows):
    """Σ hlc3 × volume and Σ volume over the hourly candles of one day's minutes: the script's sums of a day before."""
    bars = {}
    for r in rows:
        if r['v'] <= 0:
            continue
        b = bars.get(hour_of(r['t']))
        if b is None:
            bars[hour_of(r['t'])] = [r['h'], r['l'], r['c'], r['v']]
        else:
            b[0], b[1], b[2], b[3] = max(b[0], r['h']), min(b[1], r['l']), r['c'], b[3] + r['v']
    return sum((b[0] + b[1] + b[2]) / 3 * b[3] for b in bars.values()), sum(b[3] for b in bars.values())


def real_pops(logs):
    """The helper's log of the real alerts → (the yellow POPs as pop_real_scan.py reads them (`auto_decision`),
    {(ticker, New York day): the gray POPs' times} (`auto_alert`), the same of the BACKs it judged (`auto_back`))."""
    yellow, gray, backs, seen = [], collections.defaultdict(list), collections.defaultdict(list), set()
    for f in sorted(glob.glob(os.path.join(logs, '*.jsonl'))):
        for line in open(f):
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if not e.get('alert_at') or e.get('alert_id') in seen:
                continue
            if e.get('type') in ('auto_alert', 'auto_back'):
                seen.add(e.get('alert_id'))
                at = pr.when(e['alert_at'])
                (gray if e['type'] == 'auto_alert' else backs)[(e['ticker'], at.date())].append(at)
            elif e.get('type') == 'auto_decision' and e.get('stage', 'pop') != 'back':
                seen.add(e.get('alert_id'))
                at = pr.when(e['alert_at'])
                yellow.append(dict(tk=e['ticker'], at=at, sent=at.replace(second=0, microsecond=0), day=at.date(), price=e.get('price') or 0, ran=e.get('ran_pct'),
                                   vol_x=e.get('vol_x'), on_list=bool(e.get('on_list')), list_rv=e.get('list_rvol1'), bbw=e.get('bb_w'), bbo=e.get('bb_over'),
                                   body=e.get('body_pct'), high=e.get('pop_high'), reason=e.get('reason'), spread=e.get('spread_pct')))
    return yellow, gray, backs


def pop_alerts(pops, data):
    """pop_real_scan.main's alerts (the candles as loaded), for the POP plan's own rows on the same days."""
    usable = []
    for p in pops:
        a = dict(p)
        rows = data.get((a['tk'], a['day']))
        if not rows:
            continue
        one = [r for r in rows if r['t'].date() == a['day']]
        if a['high'] is None:
            width = 3 if a['day'] >= datetime.date(2026, 12, 2) else 1
            a['high'] = max((r['h'] for r in one if a['sent'] - datetime.timedelta(minutes=width) <= r['t'] < a['sent']), default=None)
        k0 = next((k for k, r in enumerate(one) if r['t'] >= a['sent']), None)
        if a['high'] is None or k0 is None:
            continue
        a.update(rows=rows, one=one, k0=k0, bands={})
        usable.append(a)
    return usable


class StockDay:
    """One stock-day of the helper's candles as the TAP replica and the plan's replay need it."""

    def __init__(self, tk, day, loaded):
        self.tk, self.day = tk, day
        self.rows = [r for r in loaded if in_session(r)]                   # with the empty minutes: the band's candles, as the helper reads them
        self.traded = [r for r in self.rows if r['v'] > 0]                 # TradingView's candles: a minute with no trade has none
        self.one = [r for r in self.traded if r['t'].date() == day]        # the day's own
        self.end = max((r['t'] for r in self.rows if r['t'].date() == day), default=None)   # the day's last candle in the file
        self.bands = {}
        self.month = self.year = None                                      # (PV, V) of the days before, or None
        self.src = {'month': 'none', 'year': 'none'}
        self.pc = None


def prior_month(sd, tws_days, trading_days):
    """The month's days before sd.day from the helper's own candles (hourly sums), Yahoo's saved daily candle for a day no
    file holds whole → ((PV, V), how many days), or None when a day is missing."""
    yahoo = cached_daily(sd.tk)
    pv = v = 0.0
    n = 0
    for d in trading_days:
        if d.year != sd.day.year or d.month != sd.day.month or d >= sd.day:
            continue
        n += 1
        own = tws_days.get((sd.tk, d))
        if own is not None and own[2]:
            pv, v = pv + own[0], v + own[1]
        elif d in yahoo:
            h, low, c, vol = yahoo[d]
            pv, v = pv + (h + low + c) / 3 * vol, v + vol
        elif yahoo and d <= max(yahoo):
            continue                                                       # Yahoo knows the stock and has no candle: no trade that day
        else:
            return None
    return (pv, v), n


def replica_taps(sd, p=None):
    """The script's TAPs of the stock-day → simulate_tap's alerts of that day, each with its candle's end."""
    sums = (sd.month[0] if sd.month else None, sd.month[1] if sd.month else None, sd.year[0] if sd.year else None, sd.year[1] if sd.year else None)
    top, high_by = None, {}
    for r in sd.one:
        top = r['h'] if top is None else max(top, r['h'])
        high_by[r['t']] = top
    pc = sd.pc
    gainer = lambda b: pc is None or b['t'] not in high_by or (high_by[b['t']] / pc - 1) * 100 >= GAINER
    taps = pinesim.simulate_tap(sd.traded, p, 3, lambda d: sums if d == sd.day else None, lambda d: pc if d == sd.day else None, gainer_of=gainer)
    return [dict(t, end=t['t'] + ONE_MIN) for t in taps if t['t'].date() == sd.day]


def on_tick(price):
    """A stop's price on the exchange's grid, rounded up: a cent from $1, a hundredth of a cent under it. A TAP candle can
    close on a print between two ticks (WFF 12-07: 1.1297); the stop over it is then 1.13, and a print at 1.1299 is not a cross."""
    tick = 0.01 if price >= 1 else 0.0001
    return round(math.ceil(price / tick - 1e-6) * tick, 4)


def alert_of(sd, sent, close, **more):
    """A TAP as pop_real_scan's buy and play want an alert: the buy stop stands at `high` (the TAP candle's close, on the tick grid)."""
    k0 = next((k for k, r in enumerate(sd.one) if r['t'] >= sent), None)
    return dict(tk=sd.tk, day=sd.day, sent=sent, high=on_tick(close), price=close, rows=sd.rows, one=sd.one, k0=k0, bands=sd.bands, **more)


def unfilled(a, over=0.0, wait=15, **_):
    """Why pop_real_scan's buy gave no fill, in words."""
    level = a['high'] * (1 + over / 100)
    until = min(a['sent'] + datetime.timedelta(minutes=wait), a['sent'].replace(hour=16, minute=0))
    for r in a['one'][a['k0']:]:
        if r['t'] >= until:
            break
        if r['h'] >= level:
            return f"the candle that reached the stop ({level:.4g}) opened {r['o']:.4g}, over the limit {level * 1.01:.4g}"
    return f"no trade at {level:.4g} or over in the {wait} minutes"


def net_at(t, amount):
    how = 'stop' if t['how'] == 'stop' else 'take-profit'
    return amount / 100 * t['pct'] - ls.fees(dict(E=t['E'], pct=t['pct'], how=how, quarter=False), amount, ls.fixed)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs')
    ap.add_argument('--taps', help='the real TAP alerts: ticker, ts, weak (t/f), price, line, … (tier_events, stage tap)')
    ap.add_argument('--real', help="the real POP / BACK alerts with TradingView's lines: ticker, ts, stage, price, svwap, mvwap, yvwap, tf")
    args = ap.parse_args()
    folder = os.path.join(args.logs, 'candles')
    data = load(folder)
    own = {(os.path.basename(f)[:-5], datetime.date.fromisoformat(os.path.basename(os.path.dirname(f)))) for f in glob.glob(os.path.join(folder, '*', '*.json'))}
    own = {k for k in own if k in data}
    days = sorted({d for _, d in own})
    regular = bk.regular_closes(folder)
    points = bv.real_points(args.real) if args.real else {}
    pops, gray, backs = real_pops(args.logs)
    # the stock's alerts of the day: the yellow POPs; every POP its file is saved for; and with the BACKs, what keeps the file going
    yellow_at, pop_at, heard_at = collections.defaultdict(list), collections.defaultdict(list), collections.defaultdict(list)
    for p in pops:
        for by in (yellow_at, pop_at, heard_at):
            by[(p['tk'], p['day'])].append(p['at'])
    for key, times in gray.items():
        if key[1] >= GRAY_SAVED:
            pop_at[key] += times
            heard_at[key] += times
    for key, times in backs.items():
        heard_at[key] += times

    def standing(key, when):
        """Where an alert at `when` stands against the stock's real alerts of the day → (after a yellow POP, after a POP of
        either colour, no more than three hours after the latest POP or BACK by then: inside the stock's own file)."""
        heard = [a for a in heard_at.get(key, ()) if a <= when]
        return (any(a <= when for a in yellow_at.get(key, ())), any(a <= when for a in pop_at.get(key, ())),
                bool(heard) and when <= max(heard) + FILE_REACH)

    # every day of a stock the files hold, as hourly sums; whole = the file goes on past that day, or reaches 19:55
    tws_days = {}
    for (tk, d), loaded in data.items():
        day_rows = [r for r in loaded if r['t'].date() == d and in_session(r)]
        if day_rows:
            whole = any(r['t'].date() > d for r in loaded) or minute_of(day_rows[-1]['t']) >= 1195
            tws_days[(tk, d)] = hourly_sums(day_rows) + (whole,)
    # the market's days: the files' and every saved Yahoo candle's (a month's earlier days are older than the files)
    trading_days = {d for _, d in tws_days}
    for f in glob.glob(os.path.join(bv.DAILY, '*.json')):
        trading_days |= {datetime.date.fromisoformat(k) for k in json.load(open(f))}
    trading_days = sorted(d for d in trading_days if d.weekday() < 5)

    # ---- the stock-days, their lines, the replica's TAPs
    sds, taps = {}, []
    for key in sorted(own):
        tk, day = key
        sd = StockDay(tk, day, data[key])
        if not sd.one:
            continue
        sds[key] = sd
        month = prior_month(sd, tws_days, trading_days)
        if month is not None:
            sd.month, sd.src['month'] = month[0], 'candles' if month[1] else 'first day'
        if key in points and sd.src['month'] != 'first day':
            fit = bv.Lines(tk, day, sd.rows, {})
            for name in ('month', 'year'):
                ab = fit.fit(name, points[key][name])
                if ab is not None:
                    setattr(sd, name, ab)
                    sd.src[name] = 'fit'
        elif key in points:
            ab = bv.Lines(tk, day, sd.rows, {}).fit('year', points[key]['year'])
            if ab is not None:
                sd.year, sd.src['year'] = ab, 'fit'
        pc = bk.prev_close(regular, tk, day)
        if pc is None:
            yahoo = cached_daily(tk)
            before = [d for d in yahoo if d < day]
            pc = yahoo[max(before)][2] if before else None
        sd.pc = pc if pc is not None and 0.2 <= sd.one[0]['o'] / pc <= 5 else None
        for t in replica_taps(sd):
            names = t['lines'].split('+')
            yellow, known, fresh = standing(key, t['end'])
            t.update(tk=tk, day=day, sd=sd, yellow=yellow, known=known, fresh=fresh,
                     firm='session' in names or any(sd.src[n] in ('fit', 'first day') for n in names))
            taps.append(t)

    in_hours = lambda t: 240 <= minute_of(t['end']) < 960
    playable = lambda t: t['close'] >= MIN_PRICE and in_hours(t)
    print(f"{len(sds)} stock-days of the helper's candles on {len(days)} days ({', '.join(f'{d:%m-%d}' for d in days)}); "
          f"{sum(k in yellow_at for k in sds)} of them with a real yellow POP that day ({sum(p['day'] in days for p in pops)} yellow POP alerts in the helper's log on those days)")

    # ---- 1. how many
    print("\n1. HOW MANY TAPS (the replica; strong = not weak = the green ones)")
    print("  the month and year lines by stock-day")
    for d in days:
        of = [sd for sd in sds.values() if sd.day == d]
        m, y = collections.Counter(sd.src['month'] for sd in of), collections.Counter(sd.src['year'] for sd in of)
        first = f"the month's first day: the session line ({m['first day']})" if m['first day'] else f"fitted to TradingView's {m['fit']:>3}, from candles {m['candles']:>3}, none {m['none']:>3}"
        print(f"    {d:%m-%d}  {len(of):>4} stock-days   month: {first:<56} |   year: fitted {y['fit']:>3}, none {y['none']:>3}")
    print(f"\n  {'':<8}{'after the first yellow POP':^27}| {'after the first POP, either colour':^45}| {'any time (a look ahead)':^25}")
    print(f"  {'':<8}{'strong':>7}{'to play*':>10}{'weak':>7}   | {'strong':>7}{'to play*':>10}{'…within 3 hours':>17}{'weak':>8}   | {'strong':>9}{'to play*':>10}{'weak':>6}")
    for d in days + [None]:
        of = [t for t in taps if d is None or t['day'] == d]
        ye, kn = [t for t in of if t['yellow']], [t for t in of if t['known']]
        s = lambda grp: sum(not t['weak'] for t in grp)
        sp = lambda grp: sum(not t['weak'] and playable(t) for t in grp)
        print(f"  {'all' if d is None else format(d, '%m-%d'):<8}{s(ye):>7}{sp(ye):>10}{sum(t['weak'] for t in ye):>7}   | {s(kn):>7}{sp(kn):>10}{sp([t for t in kn if t['fresh']]):>17}"
              f"{sum(t['weak'] for t in kn):>8}   | {s(of):>9}{sp(of):>10}{sum(t['weak'] for t in of):>6}")
    print("  * to play = the strong ones at $0.50 and over, 04:00-16:00 New York")
    lines_of = lambda grp: ', '.join(f'{k} {v}' for k, v in collections.Counter(t['lines'] for t in grp).most_common()) or 'none'
    print(f"  the strong ones by line: after the first yellow POP: {lines_of([t for t in taps if t['yellow'] and not t['weak']])} | after the first POP: "
          f"{lines_of([t for t in taps if t['known'] and not t['weak']])} | any time: {lines_of([t for t in taps if not t['weak']])}")
    fitted = [sd for sd in sds.values() if sd.src['year'] == 'fit']
    on_fit = [t for t in taps if t['sd'].src['year'] == 'fit' and not t['weak']]
    year_only = [t for t in on_fit if t['lines'] == 'year']
    print(f"  what the missing year line costs: on the {len(fitted)} stock-days with a fitted year line the replica has {len(on_fit)} strong TAPs, "
          f"{len(year_only)} of them on the year line alone (on {len({(t['tk'], t['day']) for t in year_only})} stock-day); the other {len(sds) - len(fitted)} stock-days have no year line")
    lined = [t for t in taps if t['sd'].src['month'] in ('fit', 'candles') and not t['weak']]
    print(f"  what a missing month line costs: on the stock-days with a month line of its own (not the month's first day) the replica has {len(lined)} strong TAPs, "
          f"{sum(t['lines'] == 'month' for t in lined)} of them on the month line alone; {sum(sd.src['month'] == 'none' for sd in sds.values())} stock-days have none")
    soft = [t for t in taps if not t['firm']]
    print(f"  on a month line built from candles (not fitted, and not also the session line): {len(soft)} TAPs, {sum(not t['weak'] for t in soft)} strong, "
          f"{sum(not t['weak'] and t['known'] for t in soft)} strong after the first POP")

    real = []
    if args.taps:
        for r in csv.DictReader(open(args.taps)):
            at = datetime.datetime.fromtimestamp(int(r['ts']), ET)
            real.append(dict(tk=r['ticker'], at=at, day=at.date(), weak=r['weak'] in ('t', 'true'), price=float(r['price']), line=r['line']))
        live_from = {d: min(x['at'] for x in real if x['day'] == d) for d in {x['day'] for x in real}}
        pool = [t for t in taps if t['day'] in live_from and t['end'] >= live_from[t['day']] - ONE_MIN]
        used = set()
        for x in real:
            x['sd'] = sds.get((x['tk'], x['day']))
            x['seen'] = x['sd'] is not None and x['sd'].end + ONE_MIN >= x['at'].replace(second=0, microsecond=0)
            x['yellow'], x['known'], x['fresh'] = standing((x['tk'], x['day']), x['at'])
            best = None
            for i, t in enumerate(pool):
                gap = (x['at'] - t['end']).total_seconds()
                if i not in used and t['tk'] == x['tk'] and -60 <= gap <= 240 and (best is None or abs(gap) < best[1]):
                    best = (i, abs(gap))
            x['twin'] = None
            if best is not None:
                used.add(best[0])
                x['twin'] = pool[best[0]]
        print(f"\n  the replica against the real TAP alerts ({len(real)}: " + ', '.join(
            f"{d:%m-%d} from {live_from[d]:%H:%M} New York, {sum(not x['weak'] for x in real if x['day'] == d)} strong and {sum(x['weak'] for x in real if x['day'] == d)} weak"
            for d in sorted(live_from)) + "); a match = the same stock, the replica's candle ending within 4 minutes before the alert")
        for lab, grp in (('strong', [x for x in real if not x['weak']]), ('weak', [x for x in real if x['weak']])):
            no_file = [x for x in grp if x['sd'] is None]
            late = [x for x in grp if x['sd'] is not None and not x['seen']]
            seen = [x for x in grp if x['seen']]
            got = [x for x in seen if x['twin'] is not None]
            miss = collections.Counter(x['line'] for x in seen if x['twin'] is None)
            print(f"    the {len(grp)} real {lab} ones: {len(no_file)} on a stock with no candle file that day, {len(late)} after their file's end, "
                  f"{len(seen)} inside a file: the replica has {len(got)} of those ({sum(x['twin']['weak'] == x['weak'] for x in got)} in the same colour, "
                  f"{sum(abs(x['twin']['close'] / x['price'] - 1) <= 0.002 for x in got)} with the same close)"
                  + (f"; not found, by the real alert's line: {', '.join(f'{k} {v}' for k, v in miss.most_common())}" if miss else ''))
        alone = [t for i, t in enumerate(pool) if i not in used]
        print(f"    the replica's TAPs in those hours with no real alert: {sum(not t['weak'] for t in alone)} strong, {sum(t['weak'] for t in alone)} weak "
              f"(of its {sum(not t['weak'] for t in pool)} strong and {sum(t['weak'] for t in pool)} weak)")

    # ---- the alerts to play
    def alerts_of(want):
        out = []
        for t in taps:
            if want(t) and playable(t):
                a = alert_of(t['sd'], t['end'], t['close'], tap=t)
                if a['k0'] is not None:
                    out.append(a)
        return out

    asked = alerts_of(lambda t: t['yellow'] and not t['weak'])
    known = alerts_of(lambda t: t['known'] and not t['weak'])
    sets = [
        ('strong, after the first yellow POP', asked),
        ('strong, after the first POP, either colour', known),
        ('  …within 3 hours of the stock\'s latest alert', [a for a in known if a['tap']['fresh']]),
        ('  …on the session line or a fitted line', [a for a in known if a['tap']['firm']]),
        ('  …on the session line', [a for a in known if 'session' in a['tap']['lines']]),
        ('weak, after the first POP (for context)', alerts_of(lambda t: t['known'] and t['weak'])),
        ('strong, ANY TIME (a look ahead)', alerts_of(lambda t: not t['weak'])),
    ]

    def stats(trs, amount=300):
        net = [net_at(t, amount) for t in trs]
        per = [sum(x for x, t in zip(net, trs) if t['a']['day'] == d) for d in days]
        had = [any(t['a']['day'] == d for t in trs) for d in days]
        return dict(n=len(trs), per=per, had=had, total=sum(net), win=100 * sum(x > 0 for x in net) / len(net) if net else 0,
                    avg=statistics.fmean(t['pct'] for t in trs) if trs else 0, best2=sum(sorted(net, reverse=True)[2:]),
                    up=sum(x > 0 for x in per), worst=min(net, default=0), worst_day=min((x for x, h in zip(per, had) if h), default=0))

    by_day = lambda s: ' / '.join(f'{x:+.0f}' if h else '—' for x, h in zip(s['per'], s['had']))
    day_head = ' / '.join(f'{d:%m-%d}' for d in days)
    HEAD = f"  {'':<56}{'alerts':>6} {'fill':>5} {'trades':>6} {'win':>5} {'avg':>7} {'net':>7} {'no best 2':>9} {'days +':>6}   {day_head}"

    def lines(rows_, per_day, hard):
        pr.PESS = hard
        out = []
        for name, al, buy_kw, exit_kw in rows_:
            fills = sum(pr.buy(a, **buy_kw) is not None for a in al)
            s = stats(pr.trades(al, buy_kw, exit_kw, per_day))
            out.append(f"  {name:<56}{len(al):>6} {fills:>5} {s['n']:>6} {s['win']:>4.0f}% {s['avg']:>+6.1f}% {s['total']:>+6.0f}$ {s['best2']:>+8.0f}$ {s['up']:>4}/{len(days)}   {by_day(s)}")
        pr.PESS = False
        return out

    def block(title, rows_, five=True):
        """The table for the first five fills a day; every fill and the hard count only where they differ."""
        base = lines(rows_, 5 if five else None, False)
        print(f"\n  {title}: {'the first five fills a day' if five else 'every fill'}")
        print(HEAD)
        print('\n'.join(base))
        kinds = [('every fill', None, False), ('the hard count, the first five fills a day', 5, True), ('the hard count, every fill', None, True)] if five else [('the hard count', None, True)]
        same = []
        for lab, per_day, hard in kinds:
            other = lines(rows_, per_day, hard)
            if other == base:
                same.append(lab)
            else:
                print(f"  {title}: {lab}")
                print('\n'.join(other))
        if same:
            print(f"  ({'; '.join(same)}: the same, row for row" + (' — no day has more than five fills' if 'every fill' in same else '') + ')')

    print("\n2. THE REPLICA'S TAPS BOUGHT OVER THE TAP CANDLE'S CLOSE: the plan's rules, $300 a trade, net after commissions")
    print("   (alerts = to play; fill = the buy stop filled within its 15 minutes; then one trade a stock a day; no best 2 = the net without the two best trades)")
    block('the buy at the close, kept over the 2-minute band', [(name, al, BUY, BAND2) for name, al in sets])
    for lab, al in (('strong, after the first yellow POP', asked), ('strong, after the first POP, either colour', known)):
        block(f'{lab}, by the buy and the exit', [(f'the buy at the close, {name}', al, BUY, ex) for name, ex in EXITS]
              + [(f'the buy 1% over the close, {name}', al, BUY_OVER, ex) for name, ex in EXITS])

    def listing(al, exit_kw):
        trs = pr.trades(al, BUY, exit_kw, None)
        pr.PESS = True
        hard = [pr.play(t['a'], t['j'], t['E'], **exit_kw) for t in trs]
        pr.PESS = False
        ends = collections.Counter(t['how'] for t in trs)
        waits = [int((t['a']['one'][t['j']]['t'] - t['a']['sent']).total_seconds() // 60) for t in trs]
        print(f"    {len(trs)} trades: {ends['stop']} stopped, {ends['target']} sold at +20%, {ends['kept']} kept past +20%, {ends['open']} open at the file's end; "
              f"{sum(w == 0 for w in waits)} bought in the minute after the TAP candle, {sum(1 <= w <= 4 for w in waits)} within five, {sum(w >= 5 for w in waits)} later")
        for t, (hp, hh) in zip(trs, hard):
            a, tap = t['a'], t['a']['tap']
            fill = a['one'][t['j']]['t'].astimezone(TZ)
            mark = ' ' if tap['yellow'] else 'g'
            late = '' if tap['fresh'] else '  [over 3 hours after the stock\'s latest alert]'
            print(f"    {a['day']:%m-%d} {fill:%H:%M}{'+1d' if fill.date() != a['day'] else '   '} {mark} {a['tk']:<6} {tap['lines']:<14} day {tap['gain_pct']:>+5.0f}%  TAP closed {a['price']:>7.4g}  "
                  f"bought {t['E']:>7.4g}  {t['pct']:>+6.1f}% {t['net']:>+7.2f}$  {t['how']:<6}" + ('' if abs(hp - t['pct']) < 1e-9 else f"  | hard count: {hp:+.1f}% {hh}") + late)

    print("\n  the strong TAPs after the first POP of either colour, every fill, the buy at the close, kept over the 2-minute band, one by one")
    print("  (New York's date, the fill's time in Asia/Tashkent; g = after a gray POP only, not in the yellow set; stop / target = sold at +20% / kept = held past +20% / open = held at the file's end)")
    listing(known, BAND2)

    # ---- 3. the real alerts
    real_yellow = real_known = []
    if real:
        print("\n3. THE REAL STRONG TAP ALERTS of 12-04 and 12-07, the same rules (the buy stop at the alert's price from the alert's minute; kept over the 2-minute band)")
        print("   (New York's date, the times in Asia/Tashkent)")
        real_alerts = []
        for x in sorted((x for x in real if not x['weak']), key=lambda x: x['at']):
            sd = x['sd']
            at = x['at'].astimezone(TZ)
            head = f"    {x['day']:%m-%d} {at:%H:%M}{'+1d' if at.date() != x['day'] else '   '} {x['tk']:<6} {x['line']:<14} TAP closed {x['price']:>7.4g}"
            note = ((' [after a gray POP only]' if x['known'] else ' [BEFORE the stock\'s first POP: a look ahead]') if not x['yellow'] else '') \
                + ('' if x['fresh'] or not x['known'] else ' [over 3 hours after the stock\'s latest alert: played on a later file]') \
                + ('' if x['twin'] is not None or not x['seen'] else ' [not in the replica]')
            if sd is None:
                print(f"{head}  not played: no candle file for the stock that day")
                continue
            if not x['seen']:
                print(f"{head}  not played: the stock's candles end at {sd.end.astimezone(TZ):%H:%M}, before the alert")
                continue
            a = alert_of(sd, x['at'].replace(second=0, microsecond=0), x['price'], real=x, tap=dict(x, lines=x['line'], gain_pct=0.0))
            if a['k0'] is None or x['price'] < MIN_PRICE or not 240 <= minute_of(a['sent']) < 960:
                print(f"{head}  not played: {'under $0.50' if x['price'] < MIN_PRICE else 'outside 04:00-16:00 New York' if a['k0'] is not None else 'no candle after the alert'}{note}")
                continue
            real_alerts.append(a)
            f = pr.buy(a, **BUY)
            if f is None:
                print(f"{head}  the buy did not fill: {unfilled(a, **BUY)}{note}")
                continue
            parts = [f"{head}  bought {f[1]:>7.4g} at {sd.one[f[0]]['t'].astimezone(TZ):%H:%M}"]
            for hard in (False, True):
                pr.PESS = hard
                pct, how = pr.play(a, f[0], f[1], **BAND2)
                parts.append(f"{'  | hard count:' if hard else ''} {pct:>+6.1f}% {net_at(dict(E=f[1], pct=pct, how=how), 300):>+7.2f}$ {how}")
            pr.PESS = False
            if parts[1].strip() == parts[2].replace('  | hard count:', '').strip():
                parts.pop()
            print(''.join(parts) + note)
        real_yellow = [a for a in real_alerts if a['real']['yellow']]
        real_known = [a for a in real_alerts if a['real']['known']]
        block('the real strong TAPs',
              [('after the first yellow POP: 2-minute band', real_yellow, BUY, BAND2), ('  …3-minute band', real_yellow, BUY, BAND3), ('  …not kept: all at +20%', real_yellow, BUY, PLAIN),
               ('  …the buy 1% over the close, 2-minute band', real_yellow, BUY_OVER, BAND2),
               ('after the first POP, either colour: 2-minute band', real_known, BUY, BAND2), ('  …3-minute band', real_known, BUY, BAND3), ('  …not kept: all at +20%', real_known, BUY, PLAIN),
               ('  …the buy 1% over the close, 2-minute band', real_known, BUY_OVER, BAND2),
               ('  …within 3 hours of its latest alert, 2-minute band', [a for a in real_known if a['real']['fresh']], BUY, BAND2),
               ('ANY TIME (a look ahead), 2-minute band', real_alerts, BUY, BAND2)])

    # ---- 4. larger sizes
    print("\n4. THE SAME $1,500 A DAY IN FEWER, LARGER TRADES: the strong TAPs, the buy at the close, the day's first fills ($ net after commissions)")

    def sizes(al, exit_kw, label):
        def rows_(hard):
            pr.PESS = hard
            out = []
            for n, amount in SIZES:
                s = stats(pr.trades(al, BUY, exit_kw, n), amount)
                out.append(f"  {f'the first {n} at ${amount:,}':<26}{s['n']:>6} {s['win']:>4.0f}% {s['total']:>+6.0f}$ {s['best2']:>+8.0f}$ {s['worst']:>+10.0f}$ {s['worst_day']:>+8.0f}$ {s['up']:>4}/{len(days)}   {by_day(s)}")
            pr.PESS = False
            return out
        base, hard = rows_(False), rows_(True)
        print(f"\n  {label}")
        print(f"  {'':<26}{'trades':>6} {'win':>5} {'net':>7} {'no best 2':>9} {'worst trade':>11} {'worst day':>9} {'days +':>6}   {day_head}")
        print('\n'.join(base))
        print('  (the hard count: the same, row for row)' if hard == base else '  the hard count\n' + '\n'.join(hard))

    for lab, al in (('after the first yellow POP', asked), ('after the first POP, either colour', known)):
        sizes(al, BAND2, f'the replica, six days, {lab}: kept over the 2-minute band')
        sizes(al, PLAIN, f'the replica, six days, {lab}: not kept (all at +20%)')
    if real:
        sizes(real_yellow, BAND2, 'the real alerts of 12-04 and 12-07 alone, after the first yellow POP: kept over the 2-minute band')
        sizes(real_known, BAND2, 'the real alerts of 12-04 and 12-07 alone, after the first POP of either colour: kept over the 2-minute band')

    # ---- 5. the POP plan on the same days
    print("\n5. FOR COMPARISON, THE POP PLAN on the same days (pop_real_scan.py's base: today's rules, the buy 1% over the POP candle's high), $300 a trade")
    base = [a for a in pop_alerts(pops, data) if pr.by_todays_rules(a)]
    late = [a for a in base if a['day'] >= GRAY_SAVED]
    for hard in (False, True):
        pr.PESS = hard
        print(f"\n  {'the hard count' if hard else 'as the other studies count'}")
        print(HEAD + '   (12-02 on)')
        for name, exit_kw in (('as set (kept over the 3-minute band)', pr.BASE_EXIT), ('kept over the 2-minute band', BAND2), ('not kept: all at +20%', PLAIN)):
            for per_day, lab in ((5, 'five a day'), (None, 'every fill')):
                fills = sum(pr.buy(a, **pr.BASE_BUY) is not None for a in base)
                s = stats(pr.trades(base, pr.BASE_BUY, exit_kw, per_day))
                s4 = stats(pr.trades(late, pr.BASE_BUY, exit_kw, per_day))
                print(f"  {f'{name}, {lab}':<56}{len(base):>6} {fills:>5} {s['n']:>6} {s['win']:>4.0f}% {s['avg']:>+6.1f}% {s['total']:>+6.0f}$ {s['best2']:>+8.0f}$ {s['up']:>4}/{len(days)}   "
                      f"{by_day(s)}   ({s4['total']:+.0f}$)")
        pr.PESS = False


if __name__ == '__main__':
    main()
