"""The POP plan with the POP judged on 5-, 10- and 15-minute candles instead of 3-minute ones: a replica on the helper's logs.

The operator, 2026-12-08: "measure same rules with higher timeframes, such as 5min, 10min, 15min, with our current logs".

There are no real 5-, 10- or 15-minute alerts (the TradingView alert runs on 3-minute candles since 12-02, on 1-minute ones
before), so the script's own POP (pinesim.simulate_pop: basis 15, pop 10%, the volume test) is run on candles of each
timeframe built from the helper's saved TWS one-minute candles, and every yellow POP it finds is played as the plan plays
a real one, with pop_real_scan.py's own functions, on the ONE-minute candles whatever the signal's timeframe:

  the rules   yellow (not weak); the pop 12% or more over its basis; the POP candle's close $0.50 or more; the alert
              (the POP candle's close) from 04:00 to 16:00 New York.
              Not applied, the candles cannot say: the RVol 1m rule for stocks on the Momentum list, the spread rule,
              and the helper's "late alert" skip.
  the buy     a buy stop 1% over the POP candle's high, limit 1% over the stop, 15 minutes from the alert; one trade a
              stock a day (a buy that never fills frees the stock for its next POP); the trades in the order they fill.
  the exit    all the shares at +20%, the stop at -10%; when +20% trades while that price stands over the Bollinger
              upper band (20, 2, EMA basis) as the last finished band candle left it, the trade is kept: the stop to
              +10% of the buy, sold at the next one-minute open after a band candle closes under its upper band. 1%
              slippage on a stop and on that sale.
  the money   $300 a trade, net of live_start_study.py's commission estimate (IBKR Pro Fixed).

For each signal timeframe (3 minutes is the replica's calibration row):
  1. THE COUNTS    yellow POPs, how many pass the rules, how many buys fill, the trades and how they end.
  2. THE RESULTS   the first five fills a day and every fill: trades, in profit, net, without the two best trades, the
                   days in profit, by day; with the band of the exit on 3-minute candles (the helper's today), on
                   2-minute ones and on the signal's own; and with the buy good for 15 minutes (as now) or for five
                   candles of the signal's timeframe. Then the four side by side, once more on the stock-days
                   every timeframe can judge from the day's start (see "what the data cannot show"), and each longer
                   candle's trades against the 3-minute one's in the same stock that day (when, at what price).
  3. THE SAME ON THE HARD COUNT   the low of the buy's own minute counts against the stop.
  4. CALIBRATION   12-02 to 12-07 only: the 3-minute replica against the REAL 3-minute alerts of the helper's journal
                   (pop_real_scan.py's "as set"): which alerts it finds, which trades it shares, the nets side by side.
  5. THE TRADES    at 5, 10 and 15 minutes, five a day, one by one.

The candles the replica reads are the chart's, not TWS's file as it is: a TWS file has a flat candle with no volume for
every minute without a trade, and (12-07) the night session; TradingView's chart has neither, so its basis and its
"20 candles before" reach back over candles that traded. Fed the file as it is, the 3-minute replica sends 555 yellow POPs
where the real alert sent 322 and 229 of them are real ones; fed the minutes that traded between 04:00 and 20:00, 310 and
272 (`--as-loaded` runs it the old way). The trades are played on the file's one-minute candles as they are, and the
exit's band is built from them, as pop_real_scan.py does.

What the data cannot show:
  - a candle file exists only for a stock that had a 1- or 3-minute POP alert of its own that day (yellow; from 12-02
    gray too), so a higher-timeframe POP on a stock with no such alert is not seen; only those stock-days are used (a
    file also holds the trading day before: not used, those stocks were picked by what they did the day after);
  - a file holds one trading day before its own, and a yellow POP needs 23 candles behind it (the volume test's
    average), so a stock that traded in fewer candles of the timeframe that day is judged late or not at all: more
    of them the longer the candle (the counts' "ready" says how many; the results are repeated without them);
  - a file ends three hours after the stock's last real alert (unless the next day's file has the day whole): a later
    POP is not seen, a trade still open then is valued at its last candle.

Usage: python3 -I -B pop_htf_study.py <the helper's logs folder> [--as-loaded]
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
import pop_real_scan as prs  # noqa: E402
from bk_tf_study import load, aggregate, minute_of, ET  # noqa: E402
from pinesim import simulate_pop  # noqa: E402

TFS = (3, 5, 10, 15)
POP = dict(len=15, up=10.0, tol=0.0, wait=20)                 # the script's POP as the alert runs it
RAN_MIN, MIN_PRICE, FROM, TO = 12.0, 0.5, 240, 960            # auto.minRanPct, auto.minPrice, the range 04:00-16:00
NEED = 23                                                     # candles before a POP can be yellow: ta.sma(volume, 20)[3]
TASHKENT = datetime.timezone(datetime.timedelta(hours=5))
ENDS = {'stop': 'the stop', 'target': 'all at +20%', 'kept': 'kept past +20%', 'open': "open at the file's end"}


def stock_days(folder, data, as_loaded):
    """(ticker, day) → rows, for the stocks with a file in that day's own folder. load() gives a stock-day the file that
    holds most of that day; when that is the next day's file the day before is not in it, so it is put back from the
    stock's own file (the basis, the band and the volume average need it)."""
    out = {}
    for f in sorted(glob.glob(os.path.join(folder, '*', '*.json'))):
        key = (os.path.basename(f)[:-5], datetime.date.fromisoformat(os.path.basename(os.path.dirname(f))))
        rows = data.get(key)
        if not rows:
            continue
        if not as_loaded and rows[0]['t'].date() >= key[1]:
            before = [dict(t=datetime.datetime.fromtimestamp(c[0], ET), o=c[1], h=c[2], l=c[3], c=c[4], v=float(c[5]))
                      for c in json.load(open(f)).get('candles') or []]
            rows = [r for r in before if r['t'].date() < key[1]] + rows
        out[key] = rows
    return out


def chart(rows):
    """The candles TradingView's chart has: the minutes that traded, 04:00-20:00 New York."""
    return [r for r in rows if r['v'] > 0 and 240 <= minute_of(r['t']) < 1200]


def replica(days, minutes, as_loaded):
    """The script's yellow POPs on `minutes`-minute candles → (the counts, the alerts that pass the rules, every yellow
    one, the stock-days with the candles the volume test needs before the day starts)."""
    n, passed, yellow, ready = collections.Counter(), [], [], set()
    for (tk, day), rows in days.items():
        bars = aggregate(rows if as_loaded else chart(rows), minutes)
        if sum(1 for b in bars if b['t'].date() < day) >= NEED:
            ready.add((tk, day))
        high = {b['t']: b['h'] for b in bars}
        one = [r for r in rows if r['t'].date() == day]
        bands = {}                                                   # one stock-day, one set of bands for its alerts
        for a in simulate_pop(bars, p=POP, back_at='touch', band=True, body=True):
            if a['kind'] != 'pop' or a['weak'] or a['t'].date() != day:
                continue
            n['yellow'] += 1
            sent = a['t'] + datetime.timedelta(minutes=minutes)      # the alert: the POP candle's close
            alert = dict(tk=tk, day=day, sent=sent, price=a['close'], ran=a['ran_pct'], high=high[a['t']], rows=rows, one=one, bands=bands)
            yellow.append(alert)
            if a['ran_pct'] is None or a['ran_pct'] < RAN_MIN - 1e-9 or a['close'] < MIN_PRICE or not FROM <= minute_of(sent) < TO:
                continue
            k0 = next((k for k, r in enumerate(one) if r['t'] >= sent), None)
            if k0 is None:
                n['no candle after'] += 1
                continue
            alert['k0'] = k0
            passed.append(alert)
    n['pass'] = len(passed)
    return n, passed, yellow, ready


def real_alerts(logs, data, start):
    """The helper's real yellow POP alerts with their candles, as pop_real_scan.main reads them (→ every one, the usable)."""
    alerts, seen = [], set()
    for f in sorted(glob.glob(os.path.join(logs, '*.jsonl'))):
        for line in open(f):
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if e.get('type') != 'auto_decision' or e.get('stage', 'pop') == 'back' or not e.get('alert_at') or e.get('alert_id') in seen:
                continue
            seen.add(e.get('alert_id'))
            sent = prs.when(e['alert_at'])
            if sent.date() < start:
                continue
            alerts.append(dict(tk=e['ticker'], sent=sent.replace(second=0, microsecond=0), day=sent.date(), price=e.get('price') or 0, ran=e.get('ran_pct'),
                               on_list=bool(e.get('on_list')), list_rv=e.get('list_rvol1'), high=e.get('pop_high'), reason=e.get('reason'), spread=e.get('spread_pct')))
    usable = []
    for a in alerts:
        rows = data.get((a['tk'], a['day']))
        if not rows:
            continue
        one = [r for r in rows if r['t'].date() == a['day']]
        if a['high'] is None:                                        # before script v56: the candle's high off the candles
            a['high'] = max((r['h'] for r in one if a['sent'] - datetime.timedelta(minutes=3) <= r['t'] < a['sent']), default=None)
        k0 = next((k for k, r in enumerate(one) if r['t'] >= a['sent']), None)
        if a['high'] is None or k0 is None:
            continue
        a.update(rows=rows, one=one, k0=k0, bands={})
        usable.append(a)
    return alerts, usable


def candle_rules(a):
    """Today's rules as far as the candles can apply them: the price, the pop's size, the hours (no list RVol, no spread)."""
    return a['price'] >= MIN_PRICE and a['ran'] is not None and a['ran'] >= RAN_MIN - 1e-9 and FROM <= minute_of(a['sent']) < TO


def summary(trs, days):
    nets = sorted((t['net'] for t in trs), reverse=True)
    per = [sum(t['net'] for t in trs if t['a']['day'] == d) for d in days]
    return dict(n=len(trs), win=100 * sum(x > 0 for x in nets) / len(nets) if nets else 0, net=sum(nets), rest=sum(nets[2:]), per=per, up=sum(x > 0.005 for x in per))


def cells(s):
    return (f"{s['n']:>3} {s['win']:>3.0f}% {s['net']:>+6.0f}$ {s['rest']:>+6.0f}$  {s['up']}/{len(s['per'])}  "
            + ' '.join(f'{x:>+5.0f}' for x in s['per']))


def head(days, label=''):
    part = f"{'n':>3} {'win':>4} {'net':>7} {'-best2':>7} {'days+':>5} " + ' '.join(f'{d:%m-%d}' for d in days)
    return f"  {label:<36}{'FIVE A DAY: ' + part}   | {'EVERY FILL: ' + part}"


def line(label, alerts, days, buy_kw, exit_kw):
    five, every = (summary(prs.trades(alerts, buy_kw, exit_kw, per), days) for per in (5, None))
    return f"  {label:<36}{'':<12}{cells(five)}   | {'':<12}{cells(every)}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs')
    ap.add_argument('--as-loaded', action='store_true', help="feed the replica the TWS files as they are (every minute, no day put back): the older studies' way")
    args = ap.parse_args()
    folder = os.path.join(args.logs, 'candles')
    data = load(folder)
    own = stock_days(folder, data, args.as_loaded)
    days = sorted({d for _, d in own})
    print(f"{len(own)} stock-days (a stock with a POP alert of its own that day), {len(days)} days: {', '.join(f'{d:%m-%d}' for d in days)} (New York); "
          f"the replica's candles: {'the TWS files as they are' if args.as_loaded else 'the minutes that traded, 04:00-20:00'}; "
          f"$300 a trade, net of commissions; played on one-minute candles")

    found = {tf: replica(own, tf, args.as_loaded) for tf in TFS}
    buys = lambda tf: (('15 min', dict(prs.BASE_BUY)),) + ((() if tf == 3 else ((f'5 candles ({5 * tf} min)', dict(prs.BASE_BUY, wait=5 * tf)),)))
    exits = lambda tf: (('3m', dict(prs.BASE_EXIT)), ('2m', dict(prs.BASE_EXIT, tf=2))) + (() if tf == 3 else ((f'{tf}m', dict(prs.BASE_EXIT, tf=tf)),))

    print("\n1. THE COUNTS (the buy good for 15 minutes; 'ready' = stock-days with the 23 candles the volume test needs before the day starts)")
    print(f"  {'signal':<8}{'ready':>8}{'yellow POPs':>13}{'pass the rules':>16}{'no candle after':>17}{'buys filled':>13}{'(5 candles)':>13}{'stocks filled':>15}{'five a day':>12}{'every fill':>12}")
    ends = {}
    for tf in TFS:
        n, passed, _, ready = found[tf]
        filled = [a for a in passed if prs.buy(a, **prs.BASE_BUY) is not None]
        longer = sum(prs.buy(a, **dict(prs.BASE_BUY, wait=5 * tf)) is not None for a in passed)
        every = prs.trades(passed, prs.BASE_BUY, prs.BASE_EXIT, None)
        ends[tf] = collections.Counter(t['how'] for t in every)
        print(f"  {str(tf) + 'm':<8}{len(ready):>8}{n['yellow']:>13}{n['pass']:>16}{n['no candle after']:>17}{len(filled):>13}{longer:>13}{len({(a['tk'], a['day']) for a in filled}):>15}"
              f"{len(prs.trades(passed, prs.BASE_BUY, prs.BASE_EXIT, 5)):>12}{len(every):>12}")
    print("  yellow POPs by day: " + '; '.join(f"{tf}m " + ' / '.join(str(sum(a['day'] == d for a in found[tf][2])) for d in days) for tf in TFS))
    print("  passing the rules, by New York hour of the alert (04-07 / 07-09:30 / 09:30-11 / 11-16): "
          + '; '.join(f"{tf}m " + ' / '.join(str(sum(lo <= minute_of(a['sent']) < hi for a in found[tf][1])) for lo, hi in ((240, 420), (420, 570), (570, 660), (660, 960))) for tf in TFS))
    print("  how every fill ends (the stop / all at +20% / kept past +20% / still open at the file's end): "
          + '; '.join(f"{tf}m " + ' / '.join(str(ends[tf][k]) for k in ('stop', 'target', 'kept', 'open')) for tf in TFS))
    all_ready = set.intersection(*(found[tf][3] for tf in TFS))

    for pess in (False, True):
        prs.PESS = pess
        title = "3. THE SAME ON THE HARD COUNT: the low of the buy's own minute counts against the stop" if pess else '2. THE RESULTS'
        print(f"\n{title}   (win = in profit after commissions; -best2 = the net without the two best trades; days+ = days in profit)")
        for tf in TFS:
            print(f"\n  the POP on {tf}-minute candles" + (" (the replica of what runs today)" if tf == 3 else ''))
            print(head(days, 'the buy good for | the band on'))
            for bname, bkw in buys(tf):
                for ename, ekw in exits(tf):
                    mark = '  <- as set' if bname == '15 min' and ename == '3m' else ''
                    print(line(f"{bname} | {ename}", found[tf][1], days, bkw, ekw) + mark)
        print("\n  side by side, as set (15 minutes, the band on 3-minute candles):")
        print(head(days, 'signal'))
        for tf in TFS:
            print(line(f"{tf}m", found[tf][1], days, prs.BASE_BUY, prs.BASE_EXIT))
        print(f"\n  the same on the {len(all_ready)} stock-days every timeframe can judge from the day's start:")
        print(head(days, 'signal'))
        for tf in TFS:
            print(line(f"{tf}m", [a for a in found[tf][1] if (a['tk'], a['day']) in all_ready], days, prs.BASE_BUY, prs.BASE_EXIT))
        if pess:
            continue
        # where a longer candle and the 3-minute one both trade a stock that day: when and at what price
        key, minute = (lambda t: (t['a']['tk'], t['a']['day'])), (lambda t: t['a']['one'][t['j']]['t'])
        base = {key(t): t for t in prs.trades(found[3][1], prs.BASE_BUY, prs.BASE_EXIT, None)}
        print("\n  against the 3-minute POP's trade of the same stock and day (every fill, as set):")
        for tf in TFS[1:]:
            trs = prs.trades(found[tf][1], prs.BASE_BUY, prs.BASE_EXIT, None)
            both = [(t, base[key(t)]) for t in trs if key(t) in base]
            dearer = [(x['E'] / y['E'] - 1) * 100 for x, y in both if x['E'] > y['E'] * 1.001]
            print(f"    {tf}m: {len(both)} of its {len(trs)} trades are in a stock the 3m trades that day: {sum(minute(x) == minute(y) for x, y in both)} bought in the same minute, "
                  f"{sum(minute(x) > minute(y) for x, y in both)} later, {sum(minute(x) < minute(y) for x, y in both)} earlier; {len(dearer)} at a higher price"
                  + (f" (median {statistics.median(dearer):+.1f}%)" if dearer else '')
                  + f"; those trades {sum(x['net'] for x, _ in both):+.0f}$ at {tf}m, {sum(y['net'] for _, y in both):+.0f}$ at 3m; its other {len(trs) - len(both)} {sum(t['net'] for t in trs) - sum(x['net'] for x, _ in both):+.0f}$")
    prs.PESS = False

    # ---- 4. calibration: the 3-minute replica against the real 3-minute alerts
    start = datetime.date(2026, 12, 2)
    every_real, real = real_alerts(args.logs, data, start)
    cal_days = sorted({a['day'] for a in real})
    rep_yellow = [a for a in found[3][2] if a['day'] >= start]
    rep_pass = [a for a in found[3][1] if a['day'] >= start]
    candle = lambda a: (a['tk'], prs.start_of(a['sent'], 3))
    real_at, rep_at = {candle(a) for a in every_real}, {candle(a) for a in rep_yellow}
    print(f"\n4. CALIBRATION, {' '.join(f'{d:%m-%d}' for d in cal_days)}: the 3-minute replica against the real 3-minute alerts of the helper's journal")
    with_file = {candle(a) for a in every_real if (a['tk'], a['day']) in own}
    print(f"  the alerts: {len(every_real)} real yellow POPs heard, {len(with_file)} of them on a stock-day with a file of its own; the replica sends {len(rep_yellow)} yellow POPs: "
          f"{len(real_at & rep_at)} on a real one's candle, {len(rep_at - real_at)} where no real yellow one came; of the {len(with_file)} real ones it could see it misses {len(with_file - rep_at)}")
    sets = (("real, today's rules in full", [a for a in real if prs.by_todays_rules(a)]),
            ('real, the rules candles can apply', [a for a in real if a['reason'] != 'late' and candle_rules(a)]),
            ('the 3-minute replica', rep_pass))
    print("  'the rules candles can apply': the price, the pop's size and the hours, without the list's RVol and the spread (a late alert left out, as the helper leaves it)")
    for pess in (False, True):
        prs.PESS = pess
        print(f"\n  {'the hard count' if pess else 'as set'}")
        print(head(cal_days, ''))
        kept = {}
        for name, al in sets:
            kept[name] = [prs.trades(al, prs.BASE_BUY, prs.BASE_EXIT, per) for per in (5, None)]
            print(f"  {name:<36}{'':<12}{cells(summary(kept[name][0], cal_days))}   | {'':<12}{cells(summary(kept[name][1], cal_days))}")
        rep5, rep_all = kept[sets[2][0]]
        for name, _ in sets[:2]:
            for label, r, p in (('five a day', kept[name][0], rep5), ('every fill', kept[name][1], rep_all)):
                at = {(t['a']['tk'], t['a']['day']): t for t in p}
                both = [(t, at[(t['a']['tk'], t['a']['day'])]) for t in r if (t['a']['tk'], t['a']['day']) in at]
                same = sum(x['a']['one'][x['j']]['t'] == y['a']['one'][y['j']]['t'] for x, y in both)
                print(f"    {name}, {label}: {len(r)} trades, the replica takes {len(both)} of them (same stock and day; {same} filled in the same minute): "
                      f"those {sum(x['net'] for x, _ in both):+.0f}$ real, {sum(y['net'] for _, y in both):+.0f}$ replica; "
                      f"the real ones it misses {sum(t['net'] for t in r) - sum(x['net'] for x, _ in both):+.0f}$ ({len(r) - len(both)}), "
                      f"its own others {sum(t['net'] for t in p) - sum(y['net'] for _, y in both):+.0f}$ ({len(p) - len(both)})")
    prs.PESS = False

    # ---- 5. the trades at 5, 10 and 15 minutes
    print("\n5. THE TRADES at 5, 10 and 15 minutes, five a day, as set (the fill's time in Asia/Tashkent; a kept trade ends at its +10% stop, +8.9% after slippage, "
          "or at a close under the band; 'hard' = the result on the hard count where it differs)")
    for tf in TFS[1:]:
        trs = prs.trades(found[tf][1], prs.BASE_BUY, prs.BASE_EXIT, 5)
        prs.PESS = True
        hard = {(t['a']['tk'], t['a']['day']): t for t in prs.trades(found[tf][1], prs.BASE_BUY, prs.BASE_EXIT, 5)}
        prs.PESS = False
        print(f"\n  the POP on {tf}-minute candles: {len(trs)} trades, {sum(t['net'] for t in trs):+.0f}$")
        for t in trs:
            a = t['a']
            h = hard.get((a['tk'], a['day']))
            print(f"    {a['one'][t['j']]['t'].astimezone(TASHKENT):%m-%d %H:%M}  {a['tk']:<6} pop {a['ran']:>5.1f}%  bought {t['E']:>8.4g}  {t['pct']:>+6.1f}% {t['net']:>+7.2f}$  {ENDS[t['how']]}"
                  + (f"   (hard: {h['pct']:+.1f}% {h['net']:+.2f}$)" if h and abs(h['pct'] - t['pct']) > 0.05 else ''))


if __name__ == '__main__':
    main()
