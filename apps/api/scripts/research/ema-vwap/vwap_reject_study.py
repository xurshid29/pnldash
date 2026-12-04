"""Up to a VWAP line, back to the Bollinger middle, and through: how often, and what does buying the bounce pay?

The operator, 2026-12-04, with EVRL of that morning and INV of the day before on the one-minute chart (BB 20 2 beside
the script's lines): "the pattern is, the stock move up towards to vwap (any vwap), touches it and falls back to
bollingerbands basis and bounces and rallies up by the bb upper row ... I see this pattern too often ... How could we
catch them?" (they bought EVRL at 1.45 by hand at the bounce; it ran to 2.18).

On the helper's TWS one-minute candles (04:00-16:00 New York; only the stock-days whose file is in that day's own folder),
with the session VWAP from those candles and the month's and the year's as bk_vwap_study.py builds them (fitted to
TradingView's own values in the real alerts, --real), the Bollinger middle = SMA 20 of the one-minute closes:

  touch    a candle's high comes within T% under a line (or over it) after five closes under that line, and the candle
           does not close more than T% over it;
  back     within the next ten candles a low comes down to the middle line (within B% over it), with no close 1% over the
           VWAP line first and none 2% under the middle;
  bounce   from that candle on, within five, the first green candle that closes over the middle: the alert. Bought at the
           next candle's open.

Also the same with the buy only when the price then breaks the VWAP line (a buy stop at the line, good for ten minutes).
Exits, on one-minute candles: the helper's (all at +20%, stop -10%); the stop 1% under the pullback's low with +20%, or
with +10%; and riding the band (the stop under the pullback's low, sold at the first close under the middle line). 1%
slippage on a stop. $300 a trade, net after research/ema-vwap/floor_study.py's commission estimate. One trade a stock at
a time; the next only once the last is over.

"this setup works well with top gainers" (the operator, the same hour): each bounce carries the day's change at it (its
close against the day before's close, from the candles) and, with --grades (pop_later_study.py's export of the real
alerts), the server's Momentum grade at the stock's latest real alert by then.

The candle files are of stocks that had a POP alert that day, so a bounce BEFORE the stock's first alert is a buy of a
stock already known to pop later: with --grades only the bounces after the stock's first real alert of the day are
counted, and the first alert that counts is the first yellow POP (--any-time lifts that, to show the size of the look
ahead).

Usage: python3 -I -B vwap_reject_study.py <the helper's candles folder> --real <vwaps.csv> [--grades <alerts.csv>] [--touch 0.5] [--basis 1]
"""
import argparse
import collections
import datetime
import glob
import os
import random
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import bk_close_study as bk  # noqa: E402
import bk_vwap_study as bv  # noqa: E402
import live_start_study as ls  # noqa: E402
import pop_later_study as pl  # noqa: E402
import session_high_study as sh  # noqa: E402
from bk_tf_study import load, minute_of, TZ  # noqa: E402

SLIP = 1.0
BELOW, PULL, BOUNCE = 5, 10, 5
ONE_MIN = datetime.timedelta(minutes=1)


def sma(xs, n):
    out, s = [], 0.0
    for i, x in enumerate(xs):
        s += x
        if i >= n:
            s -= xs[i - n]
        out.append(s / n if i >= n - 1 else None)
    return out


def detect(one, basis, line, name, touch_tol, basis_tol):
    """The pattern on one line → [{touch, back, k (the bounce candle), L (the line at the touch), low (the pullback's)}]."""
    out, i, n = [], BELOW, len(one)
    while i < n:
        ln = line[i - 1]
        ok = (ln is not None and 240 <= minute_of(one[i]['t']) < 960 and one[i]['h'] >= ln * (1 - touch_tol / 100)
              and one[i]['c'] <= ln * (1 + touch_tol / 100)
              and all(line[k] is not None and one[k]['c'] < line[k] for k in range(i - BELOW, i)))
        if not ok:
            i += 1
            continue
        back = None
        for j in range(i + 1, min(i + 1 + PULL, n)):
            if line[j] is None or basis[j] is None or one[j]['c'] > line[j] * 1.01 or one[j]['c'] < basis[j] * 0.98:
                break
            if one[j]['l'] <= basis[j] * (1 + basis_tol / 100):
                back = j
                break
        if back is None:
            i += 1
            continue
        for k in range(back, min(back + BOUNCE, n - 1)):
            if basis[k] is None or one[k]['c'] < basis[k] * 0.98:
                break
            if one[k]['c'] > one[k]['o'] and one[k]['c'] > basis[k]:
                # the run into the line: the touch's high over the lowest low of the 20 minutes before it
                run = (one[i]['h'] / min(r['l'] for r in one[max(0, i - 20):i + 1]) - 1) * 100
                out.append(dict(line=name, touch=i, back=back, k=k, L=line[k], L0=ln, basis=basis[k], low=min(r['l'] for r in one[i + 1:k + 1]), run=run))
                break
        i = back + 1
    return out


EST, PB = 30, 8          # rule 2: the line over the price for this many candles; the pullback's longest


def detect2(one, basis, line, name, touch_tol, flat_tol=1.0, min_dip=1.5, max_dip=20.0, turn=None):
    """Rule 2 (the operator, 2026-12-04, after the first rule's QTEX and LGHL "look a bit different ... they usually go up
    towards the vwap, touches them (not cross) and bounces"): the line has stood over the price for EST candles and has
    not moved more than flat_tol % in them (a line the price climbs to, not one a spike has just dragged along); a
    candle's high comes within touch_tol % of it and the candle closes under it; then a pause of 2 to PB candles that
    never closes over the line nor under the middle, its low min_dip to max_dip % under the touch's high; the bounce =
    the first green candle of the pause that closes over the candle before's high (bought at the next open), or else the
    candle that breaks the line (bought at the line).
    → [{touch, k (the bounce candle) or None, brk (the candle that breaks the line) or None, L0, low, run, calm, quiet}]"""
    out, i, n = [], EST, len(one)
    while i < n:
        ln = line[i - 1]
        ok = (ln is not None and line[i - EST] is not None and 240 <= minute_of(one[i]['t']) < 960
              and one[i]['h'] >= ln * (1 - touch_tol / 100) and one[i]['c'] < ln and one[i]['h'] <= ln * 1.01
              and abs(ln / line[i - EST] - 1) * 100 <= flat_tol
              and all(line[m] is not None and one[m]['c'] < line[m] for m in range(i - EST, i)))
        if not ok:
            i += 1
            continue
        top = one[i]['h']
        k = brk = None
        low = one[i]['l']
        end = i
        for j in range(i + 1, min(i + 1 + PB, n - 1)):
            end = j
            if line[j] is None or basis[j] is None:
                break
            low = min(low, one[j]['l'])
            if one[j]['h'] >= line[j - 1] * 1.002 and j >= i + 2:         # through the line
                brk = j
                break
            if one[j]['c'] > line[j] or one[j]['c'] < basis[j] or (top / low - 1) * 100 > max_dip:
                break
            near = turn is not None and any(basis[m] is not None and one[m]['l'] <= basis[m] * (1 + turn / 100) for m in range(i + 1, j + 1))
            green = one[j]['c'] > one[j]['o']
            # the bounce: a green candle that closes over the candle before's high; or with `turn` (the operator, on BYAH
            # 12-02: "I think bounce was at 15:53-54?", a candle sooner) the first green candle once a low of the pause
            # has come within turn % of the middle
            if k is None and j >= i + 2 and green and (top / low - 1) * 100 >= min_dip and (near if turn is not None else one[j]['c'] > one[j - 1]['h']):
                k = j
        if k is not None or (brk is not None and (top / low - 1) * 100 >= min_dip):
            before = one[max(0, i - 20):i + 1]
            run = (top / min(r['l'] for r in before) - 1) * 100
            calm = max((r['h'] / r['l'] - 1) * 100 for r in before if r['l'] > 0)          # the widest candle of the climb
            stop_at = (k if k is not None else brk)
            pause = [r['v'] for r in one[i + 1:stop_at + 1]] or [0.0]
            climb = [r['v'] for r in one[max(0, i - 4):i + 1]]
            ten = one[max(0, i - 9):i + 1]
            usd_min = statistics.fmean(r['v'] * r['c'] for r in ten)                        # dollars a minute in the climb's last ten candles
            gaps = (one[i]['t'] - ten[0]['t']).total_seconds() / 60 - (len(ten) - 1)        # minutes with no trade among them
            out.append(dict(line=name, touch=i, back=i + 1, k=k if k is not None else brk, bounce=k, brk=brk, L=line[stop_at], L0=ln, basis=basis[stop_at],
                            low=low, run=run, calm=calm, quiet=statistics.fmean(pause) < statistics.fmean(climb), usd_min=usd_min, gaps=gaps))
        i = end + 1
    return out


def play(one, j, E, stop, target=None, ride=None):
    """Bought at E at the open of candle j → (pct, how, exit index). `ride`: the middle line per candle, sold at the first close under it."""
    for k in range(j, len(one)):
        o = one[k]['o']
        if one[k]['l'] <= stop:
            return (min(stop, o) * (1 - SLIP / 100) / E - 1) * 100, 'stop', k
        if target is not None and one[k]['h'] >= target:
            return (max(target, o) / E - 1) * 100, 'take-profit', k
        if ride is not None and ride[k] is not None and one[k]['c'] < ride[k] and k + 1 < len(one):
            return (one[k + 1]['o'] * (1 - SLIP / 100) / E - 1) * 100, 'under the middle', k + 1
    return (one[-1]['c'] / E - 1) * 100, 'open at the end', len(one) - 1


def report2(events, days, args):
    """Rule 2's bounces and breaks: bought three ways, and listed."""
    idx_of = {'session': 0, 'month': 1, 'year': 2}

    def buy(e, how):
        one = e['one']
        if how in ('bounce', 'first') and e['bounce'] is not None and e['bounce'] + 1 < len(one):
            return e['bounce'] + 1, one[e['bounce'] + 1]['o']
        if how in ('break', 'first') and e['brk'] is not None:
            level = e['lines'][e['brk'] - 1][idx_of[e['line']]] * 1.002
            px = max(level, one[e['brk']]['o'])
            return (e['brk'], px) if px <= level * 1.01 else None
        return None

    def trades(how, exit_, want=lambda e: True):
        out, busy = [], {}
        for e in sorted(events, key=lambda e: (e['day'], e['one'][e['touch']]['t'])):
            one = e['one']
            key = (e['tk'], e['day'])
            b = buy(e, how)
            if b is None or not want(e) or one[e['touch']]['c'] < args.min_price or (key in busy and b[0] <= busy[key]):
                continue
            j, E = b
            low_stop = max(e['low'] * 0.99, E * 0.9)
            if exit_ == 'plan':
                pct, hw, done = play(one, j, E, E * 0.9, E * 1.2)
            elif exit_ == 'low20':
                pct, hw, done = play(one, j, E, low_stop, E * 1.2)
            elif isinstance(exit_, tuple):            # (target %, stop %)
                pct, hw, done = play(one, j, E, E * (1 - exit_[1] / 100), E * (1 + exit_[0] / 100))
            else:
                pct, hw, done = play(one, j, E, low_stop, None, e['basis_s'])
            busy[key] = done
            out.append(dict(e, j=j, E=E, pct=pct, how=hw, quarter=False))
        return out

    head = f"  {'':<56}{'trades':>6} {'win':>5} {'avg':>7} {'median':>7} {'net':>7} {'no best 2':>9} {'days +':>6}   " + ' / '.join(f'{d:%m-%d}' for d in days)

    def row(label, trs):
        if not trs:
            return f'  {label:<56}{0:>6}'
        net = [3 * t['pct'] - ls.fees(t, 300, ls.fixed) for t in trs]
        per = [sum(x for x, t in zip(net, trs) if t['day'] == d) for d in days]
        return (f"  {label:<56}{len(trs):>6} {100 * sum(x > 0 for x in net) / len(net):>4.0f}% {statistics.fmean(t['pct'] for t in trs):>+6.1f}% "
                f"{statistics.median(t['pct'] for t in trs):>+6.1f}% {sum(net):>+6.0f}$ {sum(sorted(net, reverse=True)[2:]):>+8.0f}$ {sum(x > 0 for x in per):>3}/{len(days)}   "
                + ' / '.join(f'{x:+.0f}' for x in per))

    priced = [e for e in events if e['one'][e['touch']]['c'] >= args.min_price]
    per_day = collections.Counter(e['day'] for e in priced)
    print(f"rule 2 (the line over the price for {EST} candles and flat, a touch within {args.touch:g}% that closes under it, a pause over the middle): "
          f"{len(events)} cases, {len(priced)} at ${args.min_price:g} and over ({', '.join(f'{d:%m-%d} {per_day[d]}' for d in days)}); with a bounce candle "
          f"{sum(e['bounce'] is not None for e in priced)}, with a break of the line {sum(e['brk'] is not None for e in priced)}; by line: "
          + ', '.join(f"{n} {sum(e['line'] == n for e in priced)}" for n in ('session', 'month', 'year'))
          + ('' if args.any_time else "; only after the stock's first yellow POP of the day"))
    print('$300 a trade, net after commissions; one trade a stock at a time')
    print(head)
    for how, lab in (('bounce', 'bought at the bounce candle\'s close (next open)'), ('break', 'bought on the break of the line'), ('first', 'the bounce, else the break')):
        for ex, name in (('plan', '+20% / -10%'), ('low20', 'stop under the pause\'s low, +20%'), ('ride', 'stop under the low, out under the middle')):
            print(row(f'{lab}: {name}', trades(how, ex)))
    # the operator, 2026-12-04: "if +10%/-5% ?"
    liquid50 = lambda e: e['usd_min'] >= 5e4 and e['gaps'] <= 0
    gainer = lambda e: e['chg'] is not None and e['chg'] >= 30
    print('\nother targets and stops (target / stop)')
    print(head)
    for tp, sl in ((20, 10), (10, 5), (10, 10), (15, 5), (15, 7), (20, 5), (7, 5), (5, 5)):
        print(row(f'the break: +{tp}% / -{sl}%', trades('break', (tp, sl))))
    for tp, sl in ((20, 10), (10, 5), (15, 5), (20, 5)):
        print(row(f'the break, $50K a minute and more: +{tp}% / -{sl}%', trades('break', (tp, sl), liquid50)))
    for tp, sl in ((20, 10), (10, 5), (15, 5), (20, 5)):
        print(row(f'the break, day +30% and more: +{tp}% / -{sl}%', trades('break', (tp, sl), gainer)))
    for tp, sl in ((20, 10), (10, 5), (10, 10), (7, 5), (5, 5), (15, 5), (10, 3)):
        print(row(f'the bounce inside the pause: +{tp}% / -{sl}%', trades('bounce', (tp, sl))))
    for lab, want in (('$50K a minute and more', liquid50), ('day +30% and more', gainer), ('$50K a minute and day +30%', lambda e: liquid50(e) and gainer(e)),
                      ('09:30-16:00 New York', lambda e: minute_of(e['one'][e['touch']]['t']) >= 570)):
        for tp, sl in ((10, 5), (20, 10)):
            print(row(f'the bounce, {lab}: +{tp}% / -{sl}%', trades('bounce', (tp, sl), want)))
    clk0 = lambda x: x.astimezone(TZ).strftime('%H:%M')
    a, b = trades('bounce', (10, 5)), {(t['tk'], t['day'], t['touch']): t for t in trades('bounce', (20, 10))}
    print('\n  the bounce buys one by one (times Asia/Tashkent; the date is New York\'s): +10% / -5%, and +20% / -10%')
    for t in a:
        one = t['one']
        other = b.get((t['tk'], t['day'], t['touch']))
        chg = '   — ' if t['chg'] is None else f"{t['chg']:+5.0f}%"
        print(f"    BOUNCE {t['day']:%m-%d} {t['tk']:<5} day {chg} ${t['usd_min'] / 1e3:5.0f}K/min{'*' if t['gaps'] > 0 else ' '} {t['line']:<7} {t['L0']:.4g} touched {clk0(one[t['touch']]['t'])}, "
              f"bounce {clk0(one[t['bounce']]['t'])}, break {clk0(one[t['brk']]['t']) if t['brk'] is not None else '  —  '} | bought {t['E']:.4g} at {clk0(one[t['j']]['t'])} | "
              f"{t['how']:<15} {t['pct']:+6.1f}% | at +20/-10: {'' if other is None else other['how'] + ' ' + format(other['pct'], '+.1f') + '%'}")
    # a strong stock (the operator, on VIVK 12-02 of the list: "also seems like weaker stock"; it was 8% up on the day, under
    # its falling session VWAP): the day's change, the dollars a minute, and whether the price is over its session VWAP
    # when it touches a month or year line
    def over_session(e):
        s_line = e['lines'][e['touch']][0]
        return e['line'] in ('month', 'year') and s_line is not None and e['one'][e['touch']]['c'] > s_line
    busy20 = lambda e: e['usd_min'] >= 2e4 and e['gaps'] <= 0
    for tp, sl in ((10, 10), (10, 5)):
        print(f'\nthe bounce, +{tp}% / -{sl}%: the strong stocks')
        print(head)
        for lab, want in (('all', lambda e: True), ('the session line (the price under its day\'s VWAP)', lambda e: e['line'] == 'session'),
                          ('a month or year line', lambda e: e['line'] != 'session'), ('a month or year line, the price over the session VWAP', over_session),
                          ('the day\'s change 30% and more', gainer), ('the day\'s change under 30%', lambda e: e['chg'] is not None and e['chg'] < 30),
                          ('the day\'s change 20% and more', lambda e: e['chg'] is not None and e['chg'] >= 20),
                          ('$20K a minute and more', busy20), ('under $20K a minute, or empty minutes', lambda e: not busy20(e)),
                          ('day +20% and $20K a minute', lambda e: busy20(e) and e['chg'] is not None and e['chg'] >= 20),
                          ('day +30% and $20K a minute', lambda e: busy20(e) and gainer(e)),
                          ('over the session VWAP and $20K a minute', lambda e: busy20(e) and over_session(e)),
                          ('day +20%, or over the session VWAP; and $20K a minute', lambda e: busy20(e) and (over_session(e) or (e['chg'] is not None and e['chg'] >= 20)))):
            print(row(lab, trades('bounce', (tp, sl), want)))
    base = trades('first', 'plan')
    print('\nthe bounce, else the break; +20% / -10%: split')
    print(head)
    for n in ('session', 'month', 'year'):
        print(row(f'the {n} line', [t for t in base if t['line'] == n]))
    for lab, lo, hi in (('04:00-07:00 New York', 240, 420), ('07:00-09:30', 420, 570), ('09:30-16:00', 570, 960)):
        print(row(lab, [t for t in base if lo <= minute_of(t['one'][t['touch']]['t']) < hi]))
    print(row('a calm climb (no candle over 5% wide in 20 min)', [t for t in base if t['calm'] <= 5]))
    print(row('a climb with a wide candle (over 5%)', [t for t in base if t['calm'] > 5]))
    print(row('the pause on less volume than the climb', [t for t in base if t['quiet']]))
    print(row('the pause on as much volume or more', [t for t in base if not t['quiet']]))
    for lab, lo, hi in (('the run into the line under 5%', 0, 5), ('5-10%', 5, 10), ('10-20%', 10, 20), ('20% and more', 20, 1e9)):
        print(row(lab, [t for t in base if lo <= t['run'] < hi]))
    print(row('grade A-, A or A+', [t for t in base if t['grade'] in pl.A_GRADES]))
    print(row('the day\'s change 30% and more', [t for t in base if t['chg'] is not None and t['chg'] >= 30]))
    print(row('the day\'s change under 30%', [t for t in base if t['chg'] is not None and t['chg'] < 30]))
    brk = trades('break', 'plan')
    print('\nbought on the break of the line; +20% / -10%: split')
    print(head)
    for lab, lo, hi in (('under $5K a minute in the climb, or empty minutes', 0, 5e3), ('$5K-20K a minute', 5e3, 2e4), ('$20K-50K', 2e4, 5e4), ('$50K and more', 5e4, 1e18)):
        print(row(lab, [t for t in brk if (lo <= t['usd_min'] < hi and t['gaps'] <= 0) or (lo == 0 and t['gaps'] > 0)]))
    liquid = lambda t: t['usd_min'] >= 2e4 and t['gaps'] <= 0
    print(row('$20K a minute and more, no empty minute', [t for t in brk if liquid(t)]))
    print(row('…, the day\'s change 30% and more', [t for t in brk if liquid(t) and t['chg'] is not None and t['chg'] >= 30]))
    print(row('…, the day\'s change under 30%', [t for t in brk if liquid(t) and t['chg'] is not None and t['chg'] < 30]))
    print(row('…, 09:30-16:00', [t for t in brk if liquid(t) and minute_of(t['one'][t['touch']]['t']) >= 570]))
    print(row('grade A-, A or A+', [t for t in brk if t['grade'] in pl.A_GRADES]))
    print(row('the day\'s change 30% and more', [t for t in brk if t['chg'] is not None and t['chg'] >= 30]))
    print(row('the day\'s change under 30%', [t for t in brk if t['chg'] is not None and t['chg'] < 30]))
    for lab, lo, hi in (('04:00-09:30 New York', 240, 570), ('09:30-16:00', 570, 960)):
        print(row(lab, [t for t in brk if lo <= minute_of(t['one'][t['touch']]['t']) < hi]))
    for n in ('session', 'month', 'year'):
        print(row(f'the {n} line', [t for t in brk if t['line'] == n]))
    clk = lambda x: x.astimezone(TZ).strftime('%H:%M')
    print('\n  one by one (times Asia/Tashkent; the date is New York\'s): the line, the touch, the bounce candle, the break, the buy, the result')
    for t in base:
        one = t['one']
        chg = '   — ' if t['chg'] is None else f"{t['chg']:+5.0f}%"
        print(f"    {t['day']:%m-%d} {t['tk']:<5} day {chg} {t['grade'] or ' — ':<3} ${t['usd_min'] / 1e3:5.0f}K/min{'*' if t['gaps'] > 0 else ' '} {t['line']:<7} {t['L0']:.4g} touched {clk(one[t['touch']]['t'])}, "
              f"bounce {clk(one[t['bounce']]['t']) if t['bounce'] is not None else '  —  '}, break {clk(one[t['brk']]['t']) if t['brk'] is not None else '  —  '} | "
              f"bought {t['E']:.4g} at {clk(one[t['j']]['t'])} | {t['how']:<16} {t['pct']:+6.1f}%")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('candles')
    ap.add_argument('--real', required=True)
    ap.add_argument('--touch', type=float, default=0.5)
    ap.add_argument('--basis', type=float, default=1.0)
    ap.add_argument('--min-price', type=float, default=0.5)
    ap.add_argument('--grades')
    ap.add_argument('--turn', type=float, help="rule 2: the bounce is the first green candle once the pause's low has come within this % of the middle")
    ap.add_argument('--min-usd', type=float, default=0.0, help='rule 2: at least this many dollars traded a minute in the ten candles up to the touch, none of them empty')
    ap.add_argument('--rule', type=int, default=1, choices=(1, 2), help='2 = the line established and flat over the price, a touch that does not close over it, a pause over the middle')
    ap.add_argument('--any-time', action='store_true', help="also the bounces before the stock's first real alert of the day (a look ahead: see the docstring)")
    args = ap.parse_args()
    grades = pl.real_readings(args.grades) if args.grades else {}
    # When the stock was first in the helper's hands that day: its first yellow POP alert (before 2026-12-02 only a
    # yellow POP's stock had its candles saved, so an earlier gray one is no reason for the file to be there).
    first_yellow = {}
    if args.grades:
        import csv
        for r in csv.DictReader(open(args.grades)):
            ts = int(r['ts'])
            key = (r['ticker'], datetime.datetime.fromtimestamp(ts, pl.ET).date())
            # since 2026-12-02 a gray POP's stock has its candles saved too
            if r['stage'] == 'pop' and (r['weak'] != 'true' or key[1] >= datetime.date(2026, 12, 2)):
                first_yellow[key] = min(ts, first_yellow.get(key, ts))
    regular = bk.regular_closes(args.candles)
    data = load(args.candles)
    own = {(os.path.basename(f)[:-5], datetime.date.fromisoformat(os.path.basename(os.path.dirname(f)))) for f in glob.glob(os.path.join(args.candles, '*', '*.json'))}
    data = {k: v for k, v in data.items() if k in own}
    points = bv.real_points(args.real)
    days = sorted({d for _, d in data})
    events, dailies = [], {}
    for (tk, day), rows in data.items():
        closes = [r['c'] for r in rows]
        mid_all = sma(closes, 20)
        first = next((i for i, r in enumerate(rows) if r['t'].date() == day), None)
        if first is None:
            continue
        # the day's own candles only: a file can hold the day after too (it is that day's "day before")
        last = max(i for i, r in enumerate(rows) if r['t'].date() == day)
        one, basis = rows[first:last + 1], mid_all[first:last + 1]
        if tk not in dailies:
            dailies[tk] = bv.daily(tk)
        lines_ = bv.Lines(tk, day, rows, dailies[tk])
        if (tk, day) in points:
            for name in ('month', 'year'):
                lines_.use_fit(name, lines_.fit(name, points[(tk, day)][name]))
        per = [lines_.at(r['t'] + ONE_MIN) for r in one]
        found = []
        for idx, name in enumerate(('session', 'month', 'year')):
            if args.rule == 2:
                found += detect2(one, basis, [p[idx] for p in per], name, args.touch, turn=args.turn)
            else:
                found += detect(one, basis, [p[idx] for p in per], name, args.touch, args.basis)
        # one alert a bounce candle: where two lines give the same candle, the nearer one
        by_k = {}
        for e in found:
            if e['k'] not in by_k or abs(e['L'] - one[e['k']]['c']) < abs(by_k[e['k']]['L'] - one[e['k']]['c']):
                by_k[e['k']] = e
        pc = sh.prev_close(regular, tk, day, one)
        known = grades.get((tk, day))
        for e in sorted(by_k.values(), key=lambda e: e['k']):
            at = one[e['k']]['t'] + ONE_MIN
            if grades and not args.any_time and ((tk, day) not in first_yellow or at.timestamp() < first_yellow[(tk, day)]):
                continue
            got = None
            for r in (known or []):       # the stock's latest real alert by the bounce
                if r[0] <= at.timestamp():
                    got = r
            events.append(dict(e, tk=tk, day=day, one=one, basis_s=basis, lines=per, chg=None if pc is None else (one[e['k']]['c'] / pc - 1) * 100,
                               grade=None if got is None else got[1], on_list=None if got is None else got[2]))

    if args.rule == 2:
        if args.min_usd > 0:
            events = [e for e in events if e['usd_min'] >= args.min_usd and e['gaps'] <= 0]
        report2(events, days, args)
        return

    def trades(entry, exit_, want=lambda e: True):
        out, busy = [], {}
        for e in sorted(events, key=lambda e: (e['day'], e['one'][e['k']]['t'])):
            one, k = e['one'], e['k']
            key = (e['tk'], e['day'])
            if not want(e) or one[k]['c'] < args.min_price or k + 1 >= len(one) or (key in busy and k <= busy[key]):
                continue
            if entry == 'bounce':
                j, E = k + 1, one[k + 1]['o']
            else:                                  # a buy stop at the VWAP line, ten minutes
                idx = {'session': 0, 'month': 1, 'year': 2}[e['line']]
                j = E = None
                for m in range(k + 1, min(k + 11, len(one))):
                    level = e['lines'][m - 1][idx]
                    if level is None:
                        break
                    if one[m]['h'] >= level:
                        px = max(level, one[m]['o'])
                        if px <= level * 1.01:
                            j, E = m, px
                        break
                if j is None:
                    continue
            low_stop = max(e['low'] * 0.99, E * 0.9)
            if exit_ == 'plan':
                pct, how, done = play(one, j, E, E * 0.9, E * 1.2)
            elif exit_ == 'low20':
                pct, how, done = play(one, j, E, low_stop, E * 1.2)
            elif exit_ == 'low10':
                pct, how, done = play(one, j, E, low_stop, E * 1.1)
            else:
                pct, how, done = play(one, j, E, low_stop, None, e['basis_s'])
            busy[key] = done
            out.append(dict(e, j=j, E=E, pct=pct, how=how, quarter=False))
        return out

    head = f"  {'':<52}{'trades':>6} {'win':>5} {'avg':>7} {'median':>7} {'net':>7} {'no best 2':>9} {'days +':>6}   " + ' / '.join(f'{d:%m-%d}' for d in days)

    def row(label, trs):
        if not trs:
            return f'  {label:<52}{0:>6}'
        net = [3 * t['pct'] - ls.fees(t, 300, ls.fixed) for t in trs]
        per = [sum(x for x, t in zip(net, trs) if t['day'] == d) for d in days]
        return (f"  {label:<52}{len(trs):>6} {100 * sum(x > 0 for x in net) / len(net):>4.0f}% {statistics.fmean(t['pct'] for t in trs):>+6.1f}% "
                f"{statistics.median(t['pct'] for t in trs):>+6.1f}% {sum(net):>+6.0f}$ {sum(sorted(net, reverse=True)[2:]):>+8.0f}$ {sum(x > 0 for x in per):>3}/{len(days)}   "
                + ' / '.join(f'{x:+.0f}' for x in per))

    priced = [e for e in events if e['one'][e['k']]['c'] >= args.min_price]
    per_day = collections.Counter(e['day'] for e in priced)
    print(f"{len(data)} stock-days, {days[0]} → {days[-1]}; the pattern (touch within {args.touch:g}% of a line, back within {args.basis:g}% of the middle): "
          f"{len(events)} bounces, {len(priced)} at ${args.min_price:g} and over ({', '.join(f'{d:%m-%d} {per_day[d]}' for d in days)}); "
          f"on {len({(e['tk'], e['day']) for e in priced})} stock-days; by line: " + ', '.join(f"{n} {sum(e['line'] == n for e in priced)}" for n in ('session', 'month', 'year')))
    print('$300 a trade, net after commissions; one trade a stock at a time')
    for entry, lab in (('bounce', 'BOUGHT AT THE BOUNCE (the next candle\'s open)'), ('line', 'BOUGHT ON THE BREAK OF THE VWAP LINE (a buy stop at it, 10 min)')):
        print(f'\n{lab}')
        print(head)
        for ex, name in (('plan', 'all at +20%, stop -10% (the helper\'s)'), ('low20', 'stop 1% under the pullback\'s low, +20%'),
                         ('low10', 'stop 1% under the pullback\'s low, +10%'), ('ride', 'stop under the low, sold at a close under the middle')):
            print(row(name, trades(entry, ex)))
    # The control: the same stocks bought at a random minute within half an hour of each bounce (not within 3 minutes
    # of it), the helper's exit. What the pattern adds is the gap between its row and this one.
    base_trades = trades('bounce', 'plan')
    rng = random.Random(7)
    draws = []
    for _ in range(30):
        for t in base_trades:
            one, k = t['one'], t['k']
            near = [m for m in range(max(1, k - 30), min(len(one) - 1, k + 30)) if abs(m - k) > 3 and one[m]['c'] >= args.min_price]
            if not near:
                continue
            m = rng.choice(near)
            pct, how, _ = play(one, m + 1, one[m + 1]['o'], one[m + 1]['o'] * 0.9, one[m + 1]['o'] * 1.2)
            draws.append((pct, minute_of(one[m]['t'])))
    if draws:
        fee = statistics.fmean(ls.fees(t, 300, ls.fixed) for t in base_trades) / 3
        for lab2, lo, hi in (('all hours', 240, 960), ('09:30-16:00 New York', 570, 960), ('before 09:30', 240, 570)):
            d = [p for p, mm in draws if lo <= mm < hi]
            b = [t['pct'] for t in base_trades if lo <= minute_of(t['one'][t['k']]['t']) < hi]
            if d and b:
                print(f"  control, {lab2}: the pattern {statistics.fmean(b):+.2f}% a trade ({100 * sum(x > 0 for x in b) / len(b):.0f}% up, {len(b)} trades) | "
                      f"a random minute nearby {statistics.fmean(d):+.2f}% ({100 * sum(x > 0 for x in d) / len(d):.0f}% up, {len(d)} draws); commissions about {fee:.2f}% a trade")
    for per_day in (5, 10):
        seen = collections.Counter()
        capped = []
        for t in trades('bounce', 'plan'):
            if seen[t['day']] < per_day:
                seen[t['day']] += 1
                capped.append(t)
        print(row(f"at the bounce, the helper's exit, the day's first {per_day}", capped))
    for entry, ex, lab in (('bounce', 'plan', "AT THE BOUNCE, all at +20%, stop -10%"),):
        base = trades(entry, ex)
        hows = collections.Counter(t['how'] for t in base)
        print(f"\n{lab}: split ({hows['take-profit']} reach +20%, {hows['stop']} stopped, {hows['open at the end']} open at the day's end, "
              f"those at {statistics.fmean([t['pct'] for t in base if t['how'] == 'open at the end'] or [0]):+.1f}% on average)")
        print(head)
        for name in ('session', 'month', 'year'):
            print(row(f'the {name} line', [t for t in base if t['line'] == name]))
        for lab2, lo, hi in (('04:00-07:00 New York', 240, 420), ('07:00-09:30', 420, 570), ('09:30-16:00', 570, 960)):
            print(row(lab2, [t for t in base if lo <= minute_of(t['one'][t['k']]['t']) < hi]))
        gap = lambda t: (t['L0'] / t['basis'] - 1) * 100
        for lab2, lo, hi in (('the line under 2% over the middle', -1e9, 2), ('2-5% over the middle', 2, 5), ('5% and more over the middle', 5, 1e9)):
            print(row(lab2, [t for t in base if lo <= gap(t) < hi]))
        print(row('the day\'s change at the bounce under 20%', [t for t in base if t['chg'] is not None and t['chg'] < 20]))
        for lo, hi in ((20, 50), (50, 100), (100, 1e9)):
            print(row(f"the day's change {lo}–{hi if hi < 1e9 else '…'}%", [t for t in base if t['chg'] is not None and lo <= t['chg'] < hi]))
        if grades:
            print(row('grade A-, A or A+ at the bounce', [t for t in base if t['grade'] in pl.A_GRADES]))
            print(row('on the Momentum list, B+ or lower', [t for t in base if t['on_list'] is True and t['grade'] not in pl.A_GRADES]))
            print(row('off the list', [t for t in base if t['on_list'] is False]))
            print(row('grade A-/A/A+ and the day\'s change 30% and more', [t for t in base if t['grade'] in pl.A_GRADES and t['chg'] is not None and t['chg'] >= 30]))
        for lab2, lo, hi in (('the run into the line (20 min) under 5%', 0, 5), ('5-10%', 5, 10), ('10-20%', 10, 20), ('20% and more', 20, 1e9)):
            print(row(lab2, [t for t in base if lo <= t['run'] < hi]))
        big = lambda t: t['line'] in ('month', 'year')
        print(row('month or year line, run 10% and more', [t for t in base if big(t) and t['run'] >= 10]))
        print(row('month or year line, run 10%+, 09:30-16:00', [t for t in base if big(t) and t['run'] >= 10 and minute_of(t['one'][t['k']]['t']) >= 570]))
        print(row('any line, run 10% and more, 09:30-16:00', [t for t in base if t['run'] >= 10 and minute_of(t['one'][t['k']]['t']) >= 570]))
        rising = lambda t: t['basis_s'][t['k']] is not None and t['k'] >= 5 and t['basis_s'][t['k'] - 5] is not None and t['basis_s'][t['k']] > t['basis_s'][t['k'] - 5]
        print(row('the middle line rising', [t for t in base if rising(t)]))
        print(row('the middle line flat or falling', [t for t in base if not rising(t)]))
        clk = lambda x: x.astimezone(TZ).strftime('%H:%M')
        print('\n  the trades one by one (times Asia/Tashkent): the line, its touch, the bounce, the buy, the result')
        for t in base:
            one = t['one']
            chg = '   — ' if t['chg'] is None else f"{t['chg']:+5.0f}%"
            print(f"    {t['day']:%m-%d} {t['tk']:<5} day {chg} {t['grade'] or ' — ':<3} {t['line']:<7} {t['L0']:.4g} touched {clk(one[t['touch']]['t'])}, back to the middle {clk(one[t['back']]['t'])}, "
                  f"bounce {clk(one[t['k']]['t'])} | bought {t['E']:.4g} | {t['how']:<16} {t['pct']:+6.1f}%")


if __name__ == '__main__':
    main()
