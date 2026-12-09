"""One day of the POP plan from the helper's own log: what it would have bought, and how those trades went.

The operator, 2026-12-09, trading by hand with the helper on Watch only (a paper day of -$16 on five stocks): "Let's
simulate today's POP trading by helper logs".

The helper's log is the source, as in pop_real_replay.py: its `auto_decision` lines say which POP alerts it passed
(`would_place` on Watch only, `placed` when On; also the ones only a full day or the day's money stopped) with the
alert's time and the POP candle's high. The price is from its saved one-minute candles (logs/candles/); a stock whose
file is not saved yet (the helper saves it three hours after the stock's last alert) is played on its 5-second
candles (logs/candles-5s/, an hour around the alert), and one with neither is listed as not known yet.

The plan as set in the operator's file: a buy stop 1% over the POP candle's high, limit 1% over that, 15 minutes; all
the shares at +20%, stop -10%, kept past the take-profit while over the 2-minute band (the stop to +10%, sold at a
2-minute close under the band); one trade a stock a day; the first five fills a day ($300 each, the day's $1,500).
Net after floor_study.py's commission estimate.

THE BUY BY THE SECONDS. Where the stock has 5-second candles around the alert (the helper keeps them for every POP it
passes), the buy is played on them from the second the alert came: the stop triggers at the first trade at or over its
price (at once when the price already stands over it), it fills at the first trade at or under its limit, and a
triggered buy with no such trade within 15 seconds is cancelled (auto.entryUnfilledSec). One-minute candles cannot say
this: a minute that opens over the limit reads as "never bought" though the price came back into the limit seconds
later (GOVX, 12-09), and they know nothing of the 15 seconds. With no 5-second candles the buy is pop_real_scan.py's,
by the minute. Not modelled either way: IB refusing a stock ("closing-only"), and the alert's delay beyond what its
own time says.

Since 2026-12-09 the alert is on 1-minute candles (it was 3-minute from 12-02): the POP candle and its high are a
1-minute candle's, and the rule's numbers were chosen on 3-minute alerts.

Usage: python3 -I -B pop_day_replay.py <the helper's logs folder> [--day 2026-12-09] [--pess]
"""
import argparse
import collections
import datetime
import glob
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import pop_real_scan as ps  # noqa: E402
from bk_tf_study import load, ET  # noqa: E402

TASH = datetime.timezone(datetime.timedelta(hours=5))
EXIT = dict(ps.BASE_EXIT, tf=2)
WHY = {'under_min_price': 'under $0.50', 'small_pop': 'the pop under 12%', 'low_rvol': 'list RVol 1m under 12,000%', 'wide_spread': 'spread over 5%',
       'ticker_done': 'the stock already traded today', 'stale': 'the alert came late', 'weak': 'a gray POP'}
ENDS = {'target': 'take-profit +20%', 'stop': 'stop', 'kept': 'kept over the band, then sold', 'open': 'still open at the data\'s end'}


def fine_rows(logs, tk, day):
    """The stock's 5-second files of the day → one-minute candles in the 1m files' form (every minute the files cover)."""
    mins = collections.OrderedDict()
    for f in sorted(glob.glob(os.path.join(logs, 'candles-5s', f'{day:%Y-%m-%d}', f'{tk}-*.json'))):
        for t, o, h, l, c, v, _ in json.load(open(f))['candles']:
            m = mins.setdefault(t // 60 * 60, dict(t=datetime.datetime.fromtimestamp(t // 60 * 60, ET), o=o, h=h, l=l, c=c, v=0.0))
            m['h'], m['l'], m['c'] = max(m['h'], h), min(m['l'], l), c
            m['v'] += float(v)
    return [mins[k] for k in sorted(mins)]


def ticks_of(logs, tk, day):
    """The stock's 5-second candles of the day that traded: [(t in seconds, o, h, l, c, v)], in time order."""
    out = {}
    for f in sorted(glob.glob(os.path.join(logs, 'candles-5s', f'{day:%Y-%m-%d}', f'{tk}-*.json'))):
        for t, o, h, l, c, v, _ in json.load(open(f))['candles']:
            if v > 0:
                out[t] = (t, o, h, l, c, v)
    return [out[k] for k in sorted(out)]


def buy_by_seconds(a, ticks, guard=15, wait=15):
    """The plan's buy on 5-second candles from the alert's own second → ('bought', t, price), ('cancelled', t, None)
    for a buy that triggered and found no trade inside its limit in `guard` seconds, or ('never', None, None)."""
    trigger = a['high'] * 1.01
    limit = trigger * 1.01
    start, until = a['at'].timestamp(), a['at'].timestamp() + wait * 60
    triggered = None
    for t, o, h, l, c, v in ticks:
        if t + 5 <= start:
            continue
        if t >= until and triggered is None:
            break
        if triggered is None:
            if h < trigger:
                continue
            triggered = t
            # the candle that carries the first trade over the trigger: from under it the fill is at the trigger; a
            # candle that opens over the limit fills only if it comes back into the limit
            if o <= limit:
                return 'bought', t, max(trigger, min(o, limit)) if o >= trigger else trigger
            if l <= limit:
                return 'bought', t, limit
            continue
        if t - triggered >= guard:
            return 'cancelled', triggered, None
        if l <= limit:
            return 'bought', t, min(limit, max(o, l)) if o <= limit else limit
    return ('cancelled', triggered, None) if triggered is not None else ('never', None, None)


def play(c, j, E):
    """ps.play as set, and the minute the trade ended in."""
    lo, hi = j, len(c['one'])
    pct, how = ps.play(c, j, E, **EXIT)
    # the first minute by which the same result stands: play it on a shorter and shorter day
    full = c['one']
    while lo < hi:
        mid = (lo + hi) // 2
        c['one'] = full[:mid + 1]
        got = ps.play(c, j, E, **EXIT)
        if got == (pct, how) and how != 'open':
            hi = mid
        else:
            lo = mid + 1
    c['one'] = full
    return pct, how, min(lo, len(full) - 1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs')
    ap.add_argument('--day', default=datetime.datetime.now(ET).strftime('%Y-%m-%d'))
    ap.add_argument('--pess', action='store_true')
    args = ap.parse_args()
    ps.PESS = args.pess
    day = datetime.date.fromisoformat(args.day)
    seen, alerts, skipped = set(), [], collections.Counter()
    for line in open(os.path.join(args.logs, f'{day:%Y-%m-%d}.jsonl')):
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if e.get('type') != 'auto_decision' or e.get('stage', 'pop') == 'back' or not e.get('alert_at') or e.get('alert_id') in seen:
            continue
        seen.add(e.get('alert_id'))
        sent = ps.when(e['alert_at'])
        if sent.date() != day:
            continue
        if e.get('reason') not in ps.PASSED:
            skipped[e.get('reason')] += 1
            continue
        alerts.append(dict(tk=e['ticker'], sent=sent.replace(second=0, microsecond=0), at=sent, day=day, price=e.get('price') or 0, ran=e.get('ran_pct'),
                           high=e.get('pop_high'), reason=e.get('reason')))
    one_min = load(os.path.join(args.logs, 'candles'))
    last = max((a['at'] for a in alerts), default=None)
    print(f"{day:%Y-%m-%d}, from the helper's log: {len(seen)} POP alerts judged, {len(alerts)} passed"
          + (f" (the last at {last.astimezone(TASH):%H:%M} Tashkent)" if last else '')
          + '; skipped: ' + ', '.join(f"{n} {WHY.get(k, k)}" for k, n in skipped.most_common()))
    print("the plan as set: buy stop 1% over the POP candle's high for 15 min; all at +20%, stop -10%, kept over the 2-minute band; $300 a trade, net"
          + ('; the buy minute\'s low counts against the stop' if args.pess else ''))
    fills, unknown, never, cancelled = [], [], [], []
    for a in sorted(alerts, key=lambda x: x['at']):
        rows, src = one_min.get((a['tk'], day)), '1m'
        need = a['sent'] + datetime.timedelta(minutes=16)
        if not rows or max(r['t'] for r in rows) < need:
            fine = fine_rows(args.logs, a['tk'], day)
            if fine and fine[0]['t'] <= a['sent'] and fine[-1]['t'] >= need:
                rows, src = fine, '5s'
            else:
                unknown.append(a)
                continue
        one = [r for r in rows if r['t'].date() == day]
        k0 = next((k for k, r in enumerate(one) if r['t'] >= a['sent']), None)
        if a['high'] is None or k0 is None:
            unknown.append(a)
            continue
        a.update(rows=rows, one=one, k0=k0, bands={}, src=src)
        ticks = ticks_of(args.logs, a['tk'], day)
        if ticks and ticks[0][0] <= a['at'].timestamp() and ticks[-1][0] >= a['at'].timestamp() + 16 * 60:
            what, t, px = buy_by_seconds(a, ticks)
            if what == 'never':
                never.append(a)
                continue
            if what == 'cancelled':
                a['trig'] = datetime.datetime.fromtimestamp(t, ET)
                cancelled.append(a)
                continue
            when = datetime.datetime.fromtimestamp(t, ET)
            j = next((k for k, r in enumerate(one) if r['t'] <= when < r['t'] + datetime.timedelta(minutes=1)), None)
            if j is None:
                unknown.append(a)
                continue
            a['by'] = 'seconds'
            fills.append((when, a, (j, px)))
            continue
        f = ps.buy(a)
        if f is None:
            never.append(a)
            continue
        a['by'] = 'minutes'
        fills.append((one[f[0]]['t'], a, f))
    fills.sort(key=lambda x: (x[0], x[1]['at']))
    taken, rows_out = set(), []
    for t, a, (j, E) in fills:
        if a['tk'] in taken:
            continue
        taken.add(a['tk'])
        pct, how, k = play(a, j, E)
        rows_out.append(dict(a=a, t=t, E=E, pct=pct, how=how, end=a['one'][k]['t'], net=ps.net_of(E, pct, how), data_end=a['one'][-1]['t']))
    print(f"\n  {'#':>2} {'alert':>5} {'stock':<6} {'pop high':>8} {'bought':>14} {'ended':>24} {'result':>8} {'net':>8}   candles")
    for n, r in enumerate(rows_out, 1):
        a = r['a']
        ended = f"{ENDS[r['how']]}" + ('' if r['how'] == 'open' else f" {r['end'].astimezone(TASH):%H:%M}")
        stamp = f"{r['t'].astimezone(TASH):%H:%M:%S}" if a['by'] == 'seconds' else f"{r['t'].astimezone(TASH):%H:%M}"
        print(f"  {n:>2} {a['at'].astimezone(TASH):%H:%M} {a['tk']:<6} {a['high']:>8.4g} {stamp} at {r['E']:<7.4g} {ended:>30} {r['pct']:>+7.1f}% {r['net']:>+7.2f}$"
              f"   the buy by the {a['by']}; prices to {r['data_end'].astimezone(TASH):%H:%M}" + ('  ← the day\'s five end here' if n == 5 else ''))
    five, every = rows_out[:5], rows_out
    for name, g in (('the first five fills (the plan: $300 x 5)', five), ('every fill', every)):
        if g:
            print(f"  {name}: {len(g)} trades, {sum(r['net'] > 0 for r in g)} in profit, net {sum(r['net'] for r in g):+.0f}$"
                  + (f" ({sum(r['how'] == 'open' for r in g)} still open at the data's end, counted at the last price)" if any(r['how'] == 'open' for r in g) else ''))
    if never:
        print('  passed, never bought (the price did not trade 1% over the POP candle\'s high within 15 minutes): '
              + ', '.join(f"{a['tk']} {a['at'].astimezone(TASH):%H:%M}" for a in never))
    if cancelled:
        print('  passed, triggered and cancelled (no trade inside the limit within 15 seconds of the trigger): '
              + ', '.join(f"{a['tk']} {a['trig'].astimezone(TASH):%H:%M:%S}" for a in cancelled))
    if unknown:
        print('  passed, not known yet (no candles saved so far): ' + ', '.join(f"{a['tk']} {a['at'].astimezone(TASH):%H:%M}" for a in unknown))


if __name__ == '__main__':
    main()
