"""A 1-minute POP entered by its candle's delta: at once at 20% or more, otherwise after the first green candle with 20%.

The operator, 2026-12-10, after the breakout-candle table of pop_delta_share_study.py: "can we measure this? 1 min tf
chart, when yellow POP closes we check it's green delta and if it's greater than 20% we try to enter as we do now,
otherwise we wait for the green candle to get a green +20% delta but above the pop price and enter there with the
current rules".

THE DATA. The delta needs trades finer than the candle, and the only such data are the helper's 5-second candles: an
hour around every POP it passed (12-03 → 12-08 around 3-minute POPs, 12-09 around 1-minute ones). So the 1-minute POPs
are a replica: the script's POP rule (pinesim.simulate_pop, the 1-minute alert's settings) on TWS's own 1-minute candles
of the stock's day that traded (`traded`: a chart has no candle for an empty minute), kept where the POP candle and the
half hour after it lie inside a saved hour. `--check` counts how
many of 12-09's real 1-minute alerts the replica finds at the same minute.

THE RULES, each on the same POPs (yellow, 04:00–16:00 New York, the price at or over the floor, the pop 12% or more):
  the plan      a buy stop 1% over the POP candle's high for 15 minutes, a limit 1% over that, cancelled when it has
                triggered and not filled in 15 seconds, no buy when the trigger is more than 5% over the alert's price;
                all at +20%, the stop at -10% (1% slip); $500 a trade, IB's fixed commissions.
  by the delta  the POP candle's net share (rvol-delta.pine's number, on 5-second slices) at `--cut` (20) or more: the
                plan's buy. Under it: the first candle of the next `--wait` (15) minutes that is green, closes over the
                POP's price and has a net share at the cut or more; the plan's buy over that candle's high, from its
                close, with the same 5% rule against its own close. No such candle, no trade.
  skip          the POP candle at the cut or more: the plan's buy; under it: nothing.
One trade a stock a day: the first buy that fills. The buy is played by the seconds (pop_day_replay.buy_by_seconds),
the exit by the seconds to the end of the saved hour and on TWS's minutes after it.

REAL ALERTS (`--real`). Since 2026-12-10 the helper writes down every POP of the 1-minute alert without trading it
(`auto.popCandleMinutes` 3, its `auto_recorded` lines) and keeps the 5-second candles around each yellow one. `--real`
takes those alerts (and 12-09's, the one day the automation's own alert was the 1-minute one) with the alert's own price
and high in place of the replica: the run to make once a week or two of them exist.

Usage: python3 -I -B pop_delta_entry_study.py <the helper's logs folder> [--cut 20] [--wait 15] [--floor 1] [--real] [--list] [--examples] [--check]
"""
import argparse
import collections
import datetime
import glob
import json
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import pop_real_scan as ps  # noqa: E402
import pop_day_replay as dr  # noqa: E402
import live_start_study as ls  # noqa: E402
import pop_delta_share_study as dsh  # noqa: E402
from bk_tf_study import ET  # noqa: E402
from pinesim import simulate_pop  # noqa: E402

UTC = datetime.timezone.utc
TASH = datetime.timezone(datetime.timedelta(hours=5))
POP = dict(len=15, up=10.0, tol=0.0, wait=10)
AMOUNT, TP, SL, SLIP, RAN, GAP, NEED = 500, 20.0, 10.0, 1.0, 12.0, 5.0, 30


def hours(logs):
    """(ticker, New York day) → the 5-second candles that traded, and the spans the stock's files cover."""
    ticks, spans = collections.defaultdict(dict), collections.defaultdict(list)
    for f in sorted(glob.glob(os.path.join(logs, 'candles-5s', '*', '*.json'))):
        d = json.load(open(f))
        if not d.get('candles'):
            continue
        key = (d['ticker'], ps.when(d['alert_at']).date())
        for t, o, h, l, c, v, _ in d['candles']:
            if v > 0:
                ticks[key][t] = (t, o, h, l, c, v)
        spans[key].append((d['candles'][0][0], d['candles'][-1][0] + 5))
    return {k: [v[t] for t in sorted(v)] for k, v in ticks.items()}, spans


def traded(rows):
    """TWS gives a candle for every minute, the ones nothing traded in too (volume 0: 71% of the saved candles). A chart
    has no candle for such a minute, so the script's basis and its volume test (the 20 candles before the pop) run over
    the minutes that traded. Left in, the empty ones pull the average volume down and turn gray POPs yellow: the operator
    found SAIQ 12-03 14:04 gray on the chart where the first run of this study had it yellow (2026-12-10)."""
    return [r for r in rows if r['v'] > 0]


def load_all(folder):
    """(ticker, New York day) → every saved 1-minute candle of the stock up to that day's end, from all its files (a file
    holds two trading days; `bk_tf_study.load` keeps one file a stock-day, which can be the one without the day before)."""
    by = collections.defaultdict(dict)
    for f in sorted(glob.glob(os.path.join(folder, '*', '*.json'))):
        d = json.load(open(f))
        if not d.get('candles') or d.get('span') is None:
            continue
        for c in d['candles']:
            by[d['ticker']][c[0]] = c
    out = {}
    for tk, cs in by.items():
        rows = [dict(t=datetime.datetime.fromtimestamp(c[0], ET), o=c[1], h=c[2], l=c[3], c=c[4], v=float(c[5])) for c in (cs[k] for k in sorted(cs))]
        for day in sorted({r['t'].date() for r in rows}):
            out[(tk, day)] = [r for r in rows if r['t'].date() <= day]
    return out


def minutes_of(ticks):
    out = {}
    for t, o, h, l, c, v in ticks:
        m = out.setdefault(t // 60 * 60, [o, h, l, c, 0.0])
        m[1], m[2], m[3] = max(m[1], h), min(m[2], l), c
        m[4] += v
    return out


def attempt(high, price, close_ts, ticks):
    """The plan's buy over a candle's high from that candle's close → (what, t, price)."""
    high = max(high, price)
    if (high * 1.01 / price - 1) * 100 > GAP + 1e-9:
        return 'gap', None, None
    return dr.buy_by_seconds(dict(high=high, at=datetime.datetime.fromtimestamp(close_ts, UTC)), ticks, guard=15, wait=15)


def attempt_close(close, close_ts, ticks, guard=15):
    """A buy at a candle's close: a limit 1% over it, filled by the first trade inside it within `guard` seconds, and
    never under the close itself (a print under it right after the close is the bid's; a buy pays the ask)."""
    limit = close * 1.01
    for t, o, h, l, c, v in ticks:
        if t < close_ts:
            continue
        if t >= close_ts + guard:
            break
        if o <= limit:
            return 'bought', t, max(o, close)
        if l <= limit:
            return 'bought', t, limit
    return 'cancelled', None, None


def exit_of(px, t_fill, ticks, one, span_end):
    """All at +20% or the stop at -10%: by the seconds to the saved hour's end, then on TWS's minutes → (pct, how)."""
    target, stop = px * (1 + TP / 100), px * (1 - SL / 100)
    for t, o, h, l, c, v in ticks:
        if t <= t_fill:
            continue
        if t >= span_end:
            break
        if l <= stop:
            return (min(stop, o) * (1 - SLIP / 100) / px - 1) * 100, 'stop'
        if h >= target:
            return (max(target, o) / px - 1) * 100, 'target'
    joined = datetime.datetime.fromtimestamp(span_end // 60 * 60, ET)
    rest = [r for r in one if r['t'] >= joined]
    for k, r in enumerate(rest):
        if r['l'] <= stop:
            return ((stop if k == 0 else min(stop, r['o'])) * (1 - SLIP / 100) / px - 1) * 100, 'stop'
        if r['h'] >= target:
            return ((target if k == 0 else max(target, r['o'])) / px - 1) * 100, 'target'
    return ((rest[-1]['c'] if rest else px) / px - 1) * 100, 'open'


def net_of(px, pct, how):
    return AMOUNT / 100 * pct - ls.fees(dict(E=px, pct=pct, how='stop' if how == 'stop' else 'take-profit', quarter=False), AMOUNT, ls.fixed)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs')
    ap.add_argument('--cut', type=float, default=20.0)
    ap.add_argument('--wait', type=int, default=15)
    ap.add_argument('--floor', type=float, default=1.0)
    ap.add_argument('--list', action='store_true')
    ap.add_argument('--check', action='store_true')
    ap.add_argument('--popenter', choices=('over', 'close'), default='over',
                    help="a POP at the cut or more: the plan's buy over its high (the rule as stated), or a buy at the POP candle's own close")
    ap.add_argument('--entries', action='store_true', help='the two entries side by side on the same breakout candles')
    ap.add_argument('--pane', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'pane_delta_1m_*.json'),
                    help="the pane's own net shares read on TradingView (1-second slices; pane_delta_read.py), every file that matches; 'none' = the 5-second stand-in")
    ap.add_argument('--brk', choices=('close', 'high', 'price'), default='close',
                    help="the candle waited for: closes over the POP candle's high (the operator's rule), trades over it, or only closes over the POP's price")
    ap.add_argument('--enter', choices=('over', 'close'), default='over', help="after the wait: the plan's buy over that candle's high, or a buy at its close")
    ap.add_argument('--cross', choices=('hot', 'never', 'always'), default='hot',
                    help="a slice with over half of a candle's volume: left out on a hot candle as the pane does (hot by TWS's volume, an estimate), always counted, or always left out")
    ap.add_argument('--targets', action='store_true', help='the judged POPs as ticker and the POP candle\'s first millisecond, for a look-up elsewhere')
    ap.add_argument('--real', action='store_true', help='the real 1-minute alerts of the log (auto_recorded lines, and 12-09) in place of the replica')
    ap.add_argument('--examples', action='store_true', help='every POP on one line, for checking on a chart')
    args = ap.parse_args()
    ticks_by, spans = hours(args.logs)
    data = load_all(os.path.join(args.logs, 'candles'))
    pops, no_minutes, outside = [], 0, 0
    found = collections.defaultdict(list)                       # (ticker, day) → [(the POP candle's first second, price, high, ran %)]
    if args.real:
        # the alerts themselves: the helper's `auto_recorded` lines (a yellow POP of the 1-minute alert, written down and
        # not traded, from 2026-12-10) and 12-09's decisions, the one day the automation's own alert was the 1-minute one
        for f in sorted(glob.glob(os.path.join(args.logs, '2026-*.jsonl'))):
            for ln in open(f):
                if '"auto_recorded"' not in ln and '"auto_decision"' not in ln:
                    continue
                e = json.loads(ln)
                if not e.get('alert_at') or not e.get('price') or not e.get('pop_high'):
                    continue
                at = ps.when(e['alert_at'])
                if e.get('type') == 'auto_recorded':
                    ok = e.get('weak') is not True and e.get('candle_tf') == '1'
                else:
                    ok = e.get('type') == 'auto_decision' and e.get('stage', 'pop') != 'back' and at.date() == datetime.date(2026, 12, 9) and at < dsh.THREE_AGAIN
                if ok:
                    found[(e['ticker'], at.date())].append((int(at.timestamp()) // 60 * 60 - 60, e['price'], e['pop_high'], e.get('ran_pct')))
    else:
        for key in ticks_by:
            for a in simulate_pop(traded(data[key]), p=POP, back_at='touch_close', band=True, body=True, high=True) if key in data else []:
                if a['kind'] == 'pop' and not a['weak'] and a['t'].date() == key[1]:
                    found[key].append((int(a['t'].timestamp()), a['close'], a['pop_high'], a['ran_pct']))
    no_fine = sum(1 for key in found if key not in ticks_by)
    for key in sorted(ticks_by, key=lambda k: (k[1], k[0])):
        tk, day = key
        rows = data.get(key)
        if not rows:
            no_minutes += 1
            continue
        ticks, one, mins = ticks_by[key], [r for r in rows if r['t'].date() == day], minutes_of(ticks_by[key])
        # a normal minute of the stock, as the pane counts it: the average regular-hours day of the sessions before, over 390
        rth = collections.Counter()
        for r in rows:
            if r['t'].date() < day and 570 <= r['t'].hour * 60 + r['t'].minute < 960:
                rth[r['t'].date()] += r['v']
        norm = sum(rth.values()) / len(rth) / 390 if rth else None
        for t0, price, high, ran in sorted(set(found.get(key, []))):
            at = datetime.datetime.fromtimestamp(t0, ET)
            minute = at.hour * 60 + at.minute + 1
            span = next((s for s in spans[key] if s[0] <= t0 and s[1] >= t0 + 60 + NEED * 60), None)
            if span is None:
                outside += 1
                continue
            sh, vol, n = dsh.share(ticks, t0, t0 + 60)
            if sh is None or not (240 <= minute < 960):
                continue
            pops.append(dict(tk=tk, day=day, t0=t0, close=t0 + 60, price=price, high=high, ran=ran, share=sh, n=n, minute=minute,
                             ticks=ticks, one=one, mins=mins, span=span, norm=norm))
    pane = collections.defaultdict(list)
    for f in sorted(glob.glob(args.pane)) if args.pane != 'none' else []:
        for key, v in json.load(open(f))['pops'].items():
            pane[key.split('|')[0]].append((int(key.split('|')[1]) // 1000, v))

    def share_at(p, m0, cross=args.cross):
        """The net share of the candle that starts at second m0: the pane's own reading where there is one, else from the 5-second candles."""
        if p.get('pane'):
            sh, sx, k0 = p['pane']
            k = k0 + (m0 - p['t0']) // 60
            if not 0 <= k < len(sh):
                return None
            if sx[k] is None or cross == 'never':
                return sh[k]
            if cross == 'hot':
                # the pane leaves the slice out on a hot candle only (1,000% of a normal one or more): by TWS's volume, an estimate
                m = p['mins'].get(m0)
                if not (m and p['norm'] and m[4] / p['norm'] * 100 >= 1000):
                    return sh[k]
            return sx[k]
        return dsh.share(p['ticks'], m0, m0 + 60)[0]

    no_pane = 0
    if pane:
        for p in pops:
            hit = next(((t, v) for t, v in pane[p['tk']] if 0 <= p['t0'] - t < 5 * 60), None)
            if hit is None:
                p['share5'] = None
                continue
            p['share5'], p['pane'] = p['share'], (hit[1]['share'], hit[1]['share_without_biggest_slice'], (p['t0'] - hit[0]) // 60)
            p['share'] = share_at(p, p['t0'])
            if p['t0'] == hit[0]:
                p['high'] = hit[1]['high']                     # the chart's own high: what the alert would carry
    judged = [p for p in pops if p['price'] >= args.floor and p['ran'] is not None and p['ran'] >= RAN]
    judged_all = list(judged)
    if pane:
        no_pane = sum(1 for p in judged if not p.get('pane') or p['share'] is None)
        judged = [p for p in judged if p.get('pane') and p['share'] is not None]
    days = sorted({p['day'] for p in judged})
    print(f"{len(ticks_by)} stock-days with 5-second hours ({no_minutes} without TWS minutes); "
          + (f"the log's real yellow 1-minute POPs ({no_fine} stock-days of them without 5-second candles)" if args.real else "the replica's yellow 1-minute POPs")
          + f" inside them with {NEED} minutes after: {len(pops)} ({outside} more lie outside a saved hour); at ${args.floor:g} or more with a pop of {RAN:g}% or more: "
          f"{len(judged)} on {len(days)} days ({', '.join(f'{d:%m-%d}' for d in days)})")
    if not judged:
        return
    if pane:
        off = [abs(p['share'] - p['share5']) for p in judged]
        print(f"  the net shares are the pane's own (TradingView, 1-second slices; {no_pane} POPs without a reading left out); against the 5-second stand-in they differ by a "
              f"median {statistics.median(off):.0f} points, and {sum((p['share'] >= args.cut) != (p['share5'] >= args.cut) for p in judged)} of {len(judged)} POPs change sides of {args.cut:g}%")
    print(f"  the candle waited for: green, a net of {args.cut:g}% or more, "
          + {'close': "closing over the POP candle's high", 'high': "trading over the POP candle's high", 'price': "closing over the POP's price"}[args.brk]
          + f"; then {'the buy 1% over its high' if args.enter == 'over' else 'a buy at its close'}")
    print(f"  the POP candle's net: median {statistics.median(p['share'] for p in judged):+.0f}%, {sum(p['share'] >= args.cut for p in judged)} at {args.cut:g}% or more, "
          f"{sum(p['share'] < args.cut for p in judged)} under; slices in the candle: median {statistics.median(p['n'] for p in judged):.0f} of 12")

    for name, g in ((f'at {args.cut:g}% or more', [p for p in judged if p['share'] >= args.cut]), (f'under {args.cut:g}%', [p for p in judged if p['share'] < args.cut])):
        c = collections.Counter(attempt(p['high'], p['price'], p['close'], p['ticks'])[0] for p in g)
        print(f"  the plan's buy on the POPs {name} ({len(g)}): filled {c['bought']}, never triggered {c['never']}, triggered and cancelled {c['cancelled']}, "
              f"the trigger over {GAP:g}% away {c['gap']}")

    if args.entries:
        clock = lambda t: datetime.datetime.fromtimestamp(t, TASH)
        WAYS = (('close', "at its close"), ('over', f"stop 1% over its high, {GAP:g}% rule"), ('free', "stop 1% over its high, no 5% rule"))

        def side_by_side(title, group, need_delta):
            """The first breakout candle after each POP (one a stock a day), entered each way, the same exit."""
            rows, seen = [], set()
            for p in sorted(group, key=lambda p: p['t0']):
                if (p['tk'], p['day']) in seen:
                    continue
                level, cand = max(p['high'], p['price']), None
                for m0 in range(p['close'], p['close'] + args.wait * 60, 60):
                    m = p['mins'].get(m0)
                    if not m or not (m[3] > m[0] and m[3] > level):
                        continue
                    sv = share_at(p, m0) if need_delta else None
                    if need_delta and (sv is None or sv < args.cut):
                        continue
                    cand = (m0 + 60, m[1], m[3], sv)
                    break
                if cand is None:
                    continue
                seen.add((p['tk'], p['day']))
                ts, hi, cl, sv = cand
                got = dict(close=attempt_close(cl, ts, p['ticks']), over=attempt(hi, cl, ts, p['ticks']),
                           free=dr.buy_by_seconds(dict(high=max(hi, cl), at=datetime.datetime.fromtimestamp(ts, UTC)), p['ticks'], guard=15, wait=15))
                res = {}
                for way, (what, t, px) in got.items():
                    if what == 'bought':
                        pct, end = exit_of(px, t, p['ticks'], p['one'], p['span'][1])
                        res[way] = dict(px=px, t=t, pct=pct, end=end, net=net_of(px, pct, end))
                    else:
                        res[way] = dict(what={'never': 'not triggered', 'cancelled': 'cancelled', 'gap': 'over 5% away'}[what])
                rows.append((p, cand, res))
            print(f"\n  {title}: {len(rows)} breakout candles")
            print(f"  {'':<38}{'filled':>7} {'won':>5} {'net':>7} {'a fill':>8} {'a candle':>9} | {' '.join(f'{d:%m-%d}' for d in days)}")
            for way, name in WAYS:
                f = [(pp, r[way]) for pp, _, r in rows if 'net' in r[way]]
                if not f:
                    print(f"  {name:<38}{0:>7}")
                    continue
                per = ' '.join(f"{sum(x['net'] for pp, x in f if pp['day'] == d):>+5.0f}" for d in days)
                tot = sum(x['net'] for _, x in f)
                print(f"  {name:<38}{len(f):>7} {100 * sum(x['net'] > 0 for _, x in f) / len(f):>4.0f}% {tot:>+6.0f}$ {tot / len(f):>+7.1f}$ {tot / len(rows):>+8.1f}$ | {per}")
            both = [(r['close'], r['over']) for _, _, r in rows if 'net' in r['close'] and 'net' in r['over']]
            if both:
                print(f"  where both filled ({len(both)}): at the close {sum(a['net'] for a, _ in both):+.0f}$, over the high {sum(b['net'] for _, b in both):+.0f}$; "
                      f"the stop's buy a median {statistics.median((b['px'] / a['px'] - 1) * 100 for a, b in both):+.1f}% higher")
            only = [r['close'] for _, _, r in rows if 'net' in r['close'] and 'net' not in r['over']]
            if only:
                print(f"  filled at the close only ({len(only)}): {sum(x['net'] for x in only):+.0f}$, {sum(x['net'] > 0 for x in only)} won")
            if args.list:
                for pp, (ts, hi, cl, sv), r in rows:
                    cell = lambda x: f"{x['px']:.3f} {x['end']} {x['net']:+.0f}$" if 'net' in x else x['what']
                    print(f"    {clock(pp['t0']):%m-%d %H:%M} {pp['tk']:<6} POP net {pp['share']:>+5.0f}% | the {clock(ts - 60):%H:%M} candle"
                          + (f" net {sv:+.0f}%" if sv is not None else '') + f", close {cl:.3f}, high {hi:.3f} | close: {cell(r['close'])} | over: {cell(r['over'])} | no 5%: {cell(r['free'])}")

        thin = [p for p in judged if p['share'] < args.cut]
        side_by_side(f"after a POP under {args.cut:g}% (the rule's own cases): a green candle at {args.cut:g}% or more closing over the POP candle's high", thin, True)
        side_by_side(f"after any POP: a green candle at {args.cut:g}% or more closing over the POP candle's high", judged, True)
        side_by_side("after any POP, the delta not asked: a green candle closing over the POP candle's high", judged_all, False)
        return

    if args.targets:
        for p in sorted(judged, key=lambda p: (p['tk'], p['t0'])):
            print(f"TARGET {p['tk']} {p['t0'] * 1000} {datetime.datetime.fromtimestamp(p['t0'], TASH):%m-%d %H:%M} {p['price']} {p['high']} {p['share']:+.0f}")
        return

    BASE = dict(cut=args.cut, wait=args.wait, brk=args.brk, enter=args.enter, cross=args.cross, popenter=args.popenter)

    def confirm(p, **o):
        """The candle waited for after a POP whose own net is under the cut: the first green one of the next `wait` minutes with a
        net at the cut or more that breaks the POP candle (`brk`) → (its close's second, high, close, net) or None."""
        o = dict(BASE, **o)
        level = p['price'] if o['brk'] == 'price' else max(p['high'], p['price'])
        for m0 in range(p['close'], p['close'] + o['wait'] * 60, 60):
            m = p['mins'].get(m0)
            if not m or not (m[3] > m[0] and (m[1] if o['brk'] == 'high' else m[3]) > level):
                continue
            sv = share_at(p, m0, o['cross'])
            if sv is None or sv < o['cut']:
                continue
            if o['enter'] == 'over' and (max(m[1], m[3]) * 1.01 / m[3] - 1) * 100 > GAP + 1e-9:
                continue
            return m0 + 60, m[1], m[3], sv
        return None

    def tries(p, rule, **o):
        """→ (what, t, price, how it was entered)."""
        o = dict(BASE, **o)
        own = share_at(p, p['t0'], o['cross']) if p.get('pane') else p['share']
        if rule != 'plan' and own >= o['cut'] and o['popenter'] == 'close':
            return attempt_close(p['price'], p['close'], p['ticks']) + ('at once',)
        if rule == 'plan' or own >= o['cut']:
            return attempt(p['high'], p['price'], p['close'], p['ticks']) + ('at once',)
        if rule == 'skip':
            return 'skipped', None, None, 'skipped'
        c = confirm(p, **o)
        if c is None:
            return 'no_candle', None, None, 'waited'
        got = attempt(c[1], c[2], c[0], p['ticks']) if o['enter'] == 'over' else attempt_close(c[2], c[0], p['ticks'])
        return got + (f"waited {(c[0] - p['close']) // 60} min",)

    def trades(group, rule, per_day=None, **o):
        fills = []
        for p in group:
            what, t, px, how = tries(p, rule, **o)
            if what == 'bought':
                fills.append((t, p, px, how))
        fills.sort(key=lambda x: x[0])
        taken, n, out = set(), collections.Counter(), []
        for t, p, px, how in fills:
            if (p['tk'], p['day']) in taken or (per_day and n[p['day']] >= per_day):
                continue
            taken.add((p['tk'], p['day']))
            n[p['day']] += 1
            pct, end = exit_of(px, t, p['ticks'], p['one'], p['span'][1])
            out.append(dict(p=p, t=t, px=px, how=how, pct=pct, end=end, net=net_of(px, pct, end)))
        return out

    def line(name, trs):
        if not trs:
            print(f"  {name:<44}{0:>4}")
            return
        per = ' '.join(f"{sum(t['net'] for t in trs if t['p']['day'] == d):>+5.0f}" for d in days)
        print(f"  {name:<44}{len(trs):>4} {100 * sum(t['net'] > 0 for t in trs) / len(trs):>4.0f}% {sum(t['net'] for t in trs):>+6.0f}$ {sum(t['net'] for t in trs) / len(trs):>+6.1f}$ | {per}")

    head = f"  {'':<44}{'n':>4} {'won':>5} {'net':>7} {'a trade':>7} | {' '.join(f'{d:%m-%d}' for d in days)}"
    for title, group, per_day in (('every stock, 04:00–16:00 New York', judged, None), ('the first four fills a day, 04:00–16:00', judged, 4),
                                  ('04:00–07:00 New York only (the plan\'s range)', [p for p in judged if p['minute'] < 420], None)):
        print(f"\n  {title} ({len(group)} POPs)\n{head}")
        line('the plan: over the POP candle\'s high', trades(group, 'plan', per_day=per_day))
        line(f'by the delta: at once at {args.cut:g}%, else wait', trades(group, 'delta', per_day=per_day))
        line(f'skip: only POPs at {args.cut:g}% or more', trades(group, 'skip', per_day=per_day))

    # what the rule changes, POP by POP
    plan, delta = trades(judged, 'plan'), trades(judged, 'delta')
    print(f"\n  the plan's trades by their POP candle's net\n{head}")
    line(f'the POP candle at {args.cut:g}% or more', [t for t in plan if t['p']['share'] >= args.cut])
    line(f'the POP candle under {args.cut:g}%', [t for t in plan if t['p']['share'] < args.cut])
    low = [p for p in judged if p['share'] < args.cut]
    got = [p for p in low if confirm(p)]
    print(f"\n  the POPs under {args.cut:g}% ({len(low)}): the candle waited for came within {args.wait} minutes for {len(got)}"
          + (f", after a median {statistics.median((confirm(p)[0] - p['close']) // 60 for p in got):.0f} minutes, "
             f"a median {statistics.median((confirm(p)[2] / p['price'] - 1) * 100 for p in got):+.1f}% over the POP's price" if got else ''))
    print(f"\n  the trades the wait made (entered after a wait)\n{head}")
    line('entered after the wait', [t for t in delta if t['how'] != 'at once'])
    same = {(t['p']['tk'], t['p']['day']) for t in delta if t['how'] != 'at once'}
    line('the plan\'s trade in the same stocks', [t for t in plan if (t['p']['tk'], t['p']['day']) in same])
    line('the plan\'s trades the rule drops', [t for t in plan if (t['p']['tk'], t['p']['day']) not in {(x['p']['tk'], x['p']['day']) for x in delta}])

    print(f"\n  other cuts and waits (every stock)\n{head}")
    for cut in (0, 10, 20, 30, 40):
        line(f'by the delta: cut {cut}%, wait {args.wait} min', trades(judged, 'delta', cut=cut))
    for wait in (5, 10, 30):
        line(f'by the delta: cut {args.cut:g}%, wait {wait} min', trades(judged, 'delta', wait=wait))
    for cut in (0, 10, 30, 40):
        line(f'skip: only POPs at {cut}% or more', trades(judged, 'skip', cut=cut))
    print(f"\n  the same rule read other ways (every stock)\n{head}")
    line("the candle only trades over the POP's high", trades(judged, 'delta', brk='high'))
    line("the candle only closes over the POP's price", trades(judged, 'delta', brk='price'))
    line("…closes over the high; bought at its close", trades(judged, 'delta', brk='close', enter='close'))
    line("…trades over the high; bought at its close", trades(judged, 'delta', brk='high', enter='close'))
    if pane:
        line('a slice with half the volume: always counted', trades(judged, 'delta', cross='never'))
        line('a slice with half the volume: never counted', trades(judged, 'delta', cross='always'))

    if args.list:
        for name, trs in (('the plan', plan), ('by the delta', delta)):
            print(f"\n  {name}: day, the POP (Tashkent), stock, price, the POP candle's net, the buy, the result")
            for t in sorted(trs, key=lambda t: t['t']):
                p = t['p']
                print(f"    {datetime.datetime.fromtimestamp(p['close'], TASH):%m-%d %H:%M} {p['tk']:<6} {p['price']:>7.3f} {p['share']:>+5.0f}% ({p['n']:>2} sl) | "
                      f"{datetime.datetime.fromtimestamp(t['t'], TASH):%H:%M:%S} at {t['px']:.3f} {t['how']:<13} | {t['end']:<6} {t['pct']:>+6.1f}% {t['net']:>+6.0f}$")

    if args.examples:
        clock = lambda t: datetime.datetime.fromtimestamp(t, TASH)
        mine = {rule: {(t['p']['tk'], t['p']['t0']) for t in trs} for rule, trs in (('plan', plan), ('delta', delta))}

        def told(p, rule):
            what, t, px, how = tries(p, rule)
            if what != 'bought':
                return {'never': 'not triggered in 15 min', 'cancelled': 'triggered, not filled, cancelled', 'gap': f'no buy: the trigger over {GAP:g}% away',
                        'no_candle': f'no such candle in {args.wait} min', 'skipped': 'skipped'}[what]
            pct, end = exit_of(px, t, p['ticks'], p['one'], p['span'][1])
            return f"bought {clock(t):%H:%M:%S} at {px:.3f}, {end} {pct:+.1f}% {net_of(px, pct, end):+.0f}$" + ('' if (p['tk'], p['t0']) in mine[rule] else ' (not the stock\'s first fill)')

        print(f"\n  every POP, by the POP candle's own minute as a chart shows it (Tashkent): stock, the alert's price, the POP candle's high, its net")
        for p in sorted(judged, key=lambda p: p['t0']):
            print(f"\n    {clock(p['t0']):%m-%d %H:%M} {p['tk']:<6} {p['price']:.3f}  high {p['high']:.3f}  net {p['share']:+.1f}%"
                  + (f" (by 5-second slices {p['share5']:+.0f}%)" if p.get('share5') is not None else f" ({p['n']} slices)"))
            if p.get('pane') and p['pane'][1][p['pane'][2]] is not None:
                m = p['mins'].get(p['t0'])
                rv = m[4] / p['norm'] * 100 if m and p['norm'] else None
                print(f"        one print holds over half of this candle's volume: with it {p['pane'][0][p['pane'][2]]:+.1f}%, without it {p['pane'][1][p['pane'][2]]:+.1f}% "
                      f"(the pane leaves it out on a hot candle; RVol by TWS's volume about {rv:,.0f}%)" if rv is not None else "        one print holds over half of this candle's volume")
            print(f"        the plan: {told(p, 'plan')}")
            if p['share'] < args.cut:
                c = confirm(p)
                if c is None:
                    print(f"        the wait: no such candle over {max(p['high'], p['price']) if args.brk != 'price' else p['price']:.3f} in {args.wait} min")
                else:
                    print(f"        the wait: the {clock(c[0] - 60):%H:%M} candle (net {c[3]:+.0f}%, high {c[1]:.3f}, close {c[2]:.3f}): {told(p, 'delta')}")

    if args.check:
        real = collections.defaultdict(set)
        for f in sorted(glob.glob(os.path.join(args.logs, '2026-12-*.jsonl'))):
            for ln in open(f):
                if '"auto_decision"' not in ln:
                    continue
                e = json.loads(ln)
                if e.get('stage', 'pop') == 'back' or not e.get('alert_at'):
                    continue
                at = ps.when(e['alert_at'])
                if at.date() == datetime.date(2026, 12, 9) and at < dsh.THREE_AGAIN:
                    real[(e['ticker'], at.date())].add(int(at.timestamp()) // 60 * 60)
        with_rows = {k: v for k, v in real.items() if k in data}
        found = total = extra = 0
        for key, times in with_rows.items():
            mine = {int(a['t'].timestamp()) + 60 for a in simulate_pop(traded(data[key]), p=POP, back_at='touch_close', band=True, body=True, high=True)
                    if a['kind'] == 'pop' and not a['weak'] and a['t'].date() == key[1]}
            total += len(times)
            found += sum(1 for t in times if t in mine or t - 60 in mine)
            extra += sum(1 for t in mine if 240 <= datetime.datetime.fromtimestamp(t, ET).hour * 60 + datetime.datetime.fromtimestamp(t, ET).minute < 960
                         and t not in times and t + 60 not in times)
        print(f"\n  the replica against 12-09's real 1-minute yellow POPs: {found} of {total} found at the same minute in {len(with_rows)} stocks with TWS minutes; "
              f"the replica marks {extra} more in those stocks (04:00–16:00)")


if __name__ == '__main__':
    main()
