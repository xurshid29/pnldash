"""The BK channel's "would buy" lines graded, beside the POPs of the same days: the helper's own log of real alerts.

The operator, 2026-12-05: "are we logging the bk alerts?", then "yes, grade them and let's compare it with POP trades".
Since 2026-12-03 the helper buys POPs only and writes down what its BK channel would have bought (`auto_back` lines,
`action: would_place`, with the order it would have sent: a limit 0.5% over the BACK's close, good for 60 seconds, the
exits from that close). This replays those lines, and the POP alerts the helper let through on the same days, on the
helper's saved one-minute candles, both with the exit as set (all at +20%, stop -10%) and two smaller ones.

  a BK    the limit of its line, in the minute after the alert: bought at that candle's open when it opens at or under
          the limit, else at the limit if the candle comes down to it, else not bought. Exits from the BACK's close
          (the line's take-profit and stop for +20% / -10%; the other exits the same way).
  a POP   every POP alert the helper let through its rules (placed, would place, or turned away only because the day,
          the range or the money was full), bought as it buys now: a stop 1% over the POP candle's high (the alert's
          `high`; read off the candles where the alert had none), limit 1% over that, 15 minutes. One trade a stock a
          day. Exits from the trigger.

In a candle the stop is asked first, then the target; a stop sells 1% under its price. $300 a trade, net after
floor_study.py's commission estimate. Only alerts of the 3-minute alert are compared (their ids end `:3`); the
one-minute BKs of the days before are printed apart. "First 5 a day" = the first five that fill, as the plan counts.

Reads decision lines only and prints no secret.
Usage: python3 -I -B bk_grade_study.py <the helper's logs folder> <the helper's candles folder> [--list]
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
import live_start_study as ls  # noqa: E402
from bk_tf_study import load, TZ  # noqa: E402

TASHKENT = datetime.timezone(datetime.timedelta(hours=5))
SLIP = 1.0
EXITS = ((20.0, 10.0), (10.0, 10.0), (7.0, 5.0))
FULL = {'no_slot', 'no_cash', 'day_full', 'range_full', 'waiting_full'}


def lines(folder):
    out = []
    for f in sorted(glob.glob(os.path.join(folder, '*.jsonl'))):
        for line in open(f):
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if e.get('type') in ('auto_back', 'auto_decision') and e.get('alert_at'):
                out.append(e)
    return out


def when(e):
    return datetime.datetime.fromisoformat(e['alert_at'].replace('Z', '+00:00')).astimezone(TZ)


def play(one, j, E, base, tp, sl, whole):
    """Bought at E in candle j; the exits stand at base x (1 + tp%) and base x (1 - sl%). `whole`: all of candle j
    came after the buy (bought at its open); else only its low is taken as after it. → (pct, how, k)"""
    target, stop = base * (1 + tp / 100), base * (1 - sl / 100)
    for k in range(j, len(one)):
        o = one[k]['o']
        if one[k]['l'] <= stop:
            return (min(stop, o if k > j else stop) * (1 - SLIP / 100) / E - 1) * 100, 'stop', k
        if one[k]['h'] >= target and (k > j or whole):
            return (max(target, o if k > j else target) / E - 1) * 100, 'take-profit', k
    return (one[-1]['c'] / E - 1) * 100, 'open at the end', len(one) - 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs')
    ap.add_argument('candles')
    ap.add_argument('--list', action='store_true')
    args = ap.parse_args()
    data = load(args.candles)
    every = lines(args.logs)

    def candles_of(e):
        t = when(e)
        rows = data.get((e['ticker'], t.date()))
        if rows is None:
            return None, None
        one = [r for r in rows if r['t'].date() == t.date()]
        minute = t.replace(second=0, microsecond=0)
        k0 = next((k for k, r in enumerate(one) if r['t'] >= minute), None)
        return one, k0

    seen, bks, pops = set(), [], []
    for e in every:
        if e['alert_id'] in seen:
            continue
        if e['type'] == 'auto_back' and e.get('action') == 'would_place' and e.get('plan'):
            seen.add(e['alert_id'])
            bks.append(e)
        elif e['type'] == 'auto_decision' and (e.get('action') in ('would_place', 'placed', 'failed') or e.get('reason') in FULL):
            seen.add(e['alert_id'])
            pops.append(e)
    tf3 = lambda e: e['alert_id'].endswith(':3')

    def bk_trade(e):
        one, k0 = candles_of(e)
        if one is None or k0 is None:
            return None
        limit, base = e['plan']['limit'], e['plan']['trigger']
        c = one[k0]
        if (c['t'] - when(e).replace(second=0, microsecond=0)).total_seconds() >= 60:
            return dict(e=e, filled=False)                       # no trade in the minute the order stood
        if c['o'] <= limit:
            E, whole = c['o'], True
        elif c['l'] <= limit:
            E, whole = limit, False
        else:
            return dict(e=e, filled=False)
        return dict(e=e, filled=True, one=one, j=k0, E=E, base=base, whole=whole)

    def pop_trade(e):
        one, k0 = candles_of(e)
        if one is None or k0 is None:
            return None
        high = e.get('pop_high')
        if high is None:                                         # an alert from before script v56: the POP candle's high off the candles
            before = [r for r in one[:k0] if (one[k0]['t'] - r['t']).total_seconds() <= 180 and r['t'] < one[k0]['t']]
            start = when(e).replace(second=0, microsecond=0) - datetime.timedelta(minutes=3)
            before = [r for r in one if start <= r['t'] < start + datetime.timedelta(minutes=3)]
            if not before:
                return None
            high = max(r['h'] for r in before)
        trigger = high * 1.01
        end = when(e) + datetime.timedelta(minutes=15)
        for k in range(k0, len(one)):
            if one[k]['t'] >= end:
                break
            if one[k]['h'] >= trigger:
                E = max(trigger, one[k]['o'])
                if E > trigger * 1.01:
                    return dict(e=e, filled=False)               # opened over the buy's limit
                return dict(e=e, filled=True, one=one, j=k, E=E, base=trigger, whole=one[k]['o'] >= trigger)
        return dict(e=e, filled=False)

    def graded(trades, per_day=None, once=False):
        """→ the filled trades kept, in the order they fill; `once`: one trade a stock a day; `per_day`: the first N fills."""
        got = sorted((t for t in trades if t and t['filled']), key=lambda t: t['one'][t['j']]['t'])
        taken, n, out = set(), collections.Counter(), []
        for t in got:
            day = t['one'][t['j']]['t'].date()
            key = (t['e']['ticker'], day)
            if (once and key in taken) or (per_day and n[day] >= per_day):
                continue
            taken.add(key)
            n[day] += 1
            out.append(t)
        return out

    def row(label, alerts, trades):
        days = sorted({t['one'][t['j']]['t'].date() for t in trades})
        cells = []
        for tp, sl in EXITS:
            res = [play(t['one'], t['j'], t['E'], t['base'], tp, sl, t['whole']) for t in trades]
            net = [3 * pct - ls.fees(dict(E=t['E'], pct=pct, how=how, quarter=False), 300, ls.fixed) for t, (pct, how, _) in zip(trades, res)]
            per = [sum(x for x, t in zip(net, trades) if t['one'][t['j']]['t'].date() == d) for d in days]
            cells.append(f"{100 * sum(x > 0 for x in net) / len(net):>3.0f}% {sum(net):>+6.0f}$ ({' / '.join(f'{x:+.0f}' for x in per)})" if net else '   —')
        print(f"  {label:<44}{alerts:>6} {len(trades):>6}   " + '   '.join(f'{c:<34}' for c in cells))

    def block(title, bk_lines, pop_lines):
        bt, pt_ = [bk_trade(e) for e in bk_lines], [pop_trade(e) for e in pop_lines]
        print(f"\n{title}")
        print(f"  {'':<44}{'alerts':>6} {'bought':>6}   " + '   '.join(f"{f'+{tp:g}% / -{sl:g}%: win, net (by day)':<34}" for tp, sl in EXITS))
        row('BK: every "would buy" line', len(bk_lines), graded(bt))
        row('BK: the first 5 that fill a day', len(bk_lines), graded(bt, 5))
        row('POP: every alert let through, one a stock', len(pop_lines), graded(pt_, None, True))
        row('POP: the first 5 that fill a day (the plan)', len(pop_lines), graded(pt_, 5, True))
        missing = sum(t is None for t in bt), sum(t is None for t in pt_)
        if any(missing):
            print(f"  (no candles for {missing[0]} BK lines and {missing[1]} POP alerts: left out)")
        return bt, pt_

    days3 = sorted({when(e).date() for e in bks if tf3(e)})
    print(f"the helper's log: {len(bks)} BK \"would buy\" lines, {len(pops)} POP alerts let through; the 3-minute alert's days: "
          f"{', '.join(f'{d:%m-%d}' for d in days3)}; $300 a trade, net after commissions, a stop sells {SLIP:g}% under its price")
    bt, pt_ = block('THE 3-MINUTE ALERT (as it runs now)', [e for e in bks if tf3(e)], [e for e in pops if tf3(e)])
    block('THE 1-MINUTE ALERT (before 12-02), for the record', [e for e in bks if not tf3(e)], [e for e in pops if not tf3(e)])

    if args.list:
        fmt = lambda t: t.astimezone(TASHKENT).strftime('%m-%d %H:%M')
        for title, trades in (('BK "would buy" lines, the 3-minute alert (times Asia/Tashkent)', bt), ('POP alerts let through that fill, one a stock a day', graded(pt_, None, True))):
            print(f"\n{title}")
            for t in sorted((x for x in trades if x), key=lambda x: when(x['e'])):
                e = t['e']
                if not t['filled']:
                    print(f"  {e['ticker']:<5} alert {fmt(when(e))} at {e['price']:<7g} not bought (never at or under its limit {e['plan']['limit']:g})" if e['type'] == 'auto_back' else
                          f"  {e['ticker']:<5} alert {fmt(when(e))} at {e['price']:<7g} not bought")
                    continue
                pct, how, k = play(t['one'], t['j'], t['E'], t['base'], 20.0, 10.0, t['whole'])
                small = play(t['one'], t['j'], t['E'], t['base'], 7.0, 5.0, t['whole'])
                print(f"  {e['ticker']:<5} alert {fmt(when(e))} at {e['price']:<7g} bought {t['E']:<7.4g} at {fmt(t['one'][t['j']]['t'])[6:]} | "
                      f"+20/-10: {how:<15} {pct:+6.1f}% at {fmt(t['one'][k]['t'])[6:]} | +7/-5: {small[1]:<15} {small[0]:+6.1f}%")


if __name__ == '__main__':
    main()
