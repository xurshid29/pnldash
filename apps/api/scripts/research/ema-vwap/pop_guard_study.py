"""The POPs the helper passed, by two things its own log knew as it decided: the POP candle's body, and how far over
the market the buy's trigger stood.

The operator, 2026-12-07, with the helper's window and a 3-minute chart of MXCT (the day's first candle one premarket
print at 1.60, no body; the quote 1.34 x 1.39 as the helper decided; the buy stop sent at 1.62): "Is it safe to buy
such moves?" Two guards the log can judge, on the real decisions (`auto_decision`, `auto_quote`, joined by the alert):

  the body        `body_pct`, the POP candle's close against its open (script v54): green, or flat / red.
  the trigger     the buy's trigger (1% over the POP candle's high) against the ask TWS quoted at the decision: how far
                  the price has to come back up before the buy can fill.

Each passed POP (placed or would-place, and those only a full day or a taken slot stopped) is played from the helper's
one-minute candles as the plan has it: a buy stop 1% over the POP candle's high, limit 1% over that, for 15 minutes,
all at +20%, stop -10%, $300, the buy minute's low counted (bk_tf_study.bracket). One trade a stock a day.

Usage: python3 -I -B pop_guard_study.py <the helper's logs folder> <the helper's candles folder>
"""
import collections
import datetime
import glob
import json
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import live_start_study as ls  # noqa: E402
from bk_tf_study import load, bracket, ET  # noqa: E402

PASSED = {'placed', 'would_place', 'day_full', 'no_slot', 'no_cash'}


def main():
    logs, candles = sys.argv[1], sys.argv[2]
    decisions, quotes = {}, {}
    for f in sorted(glob.glob(os.path.join(logs, '*.jsonl'))):
        for line in open(f):
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if e.get('type') == 'auto_decision' and e.get('alert_id') and e.get('reason') in PASSED:
                decisions.setdefault(e['alert_id'], e)
            elif e.get('type') == 'auto_quote' and e.get('alert_id'):
                quotes.setdefault(e['alert_id'], e)
    data = load(candles)
    rows, checked, same = [], 0, 0
    for aid, e in decisions.items():
        at = datetime.datetime.fromisoformat(e['alert_at'].replace('Z', '+00:00')).astimezone(ET)
        end = at.replace(second=0, microsecond=0)
        one = [r for r in data.get((e['ticker'], at.date()), ()) if r['t'].date() == at.date()]
        seen = max((r['h'] for r in one if end - datetime.timedelta(minutes=3) <= r['t'] < end), default=None)
        high = e.get('pop_high') or seen                       # the log's (script v56) or, before it, the candles'
        if e.get('pop_high') and seen:
            checked += 1
            same += abs(seen / e['pop_high'] - 1) < 0.002
        if high is None or at.date() < datetime.date(2026, 12, 2):       # the alert was a 1-minute one before 12-02
            continue
        q = quotes.get(aid, {})
        ask = q.get('ask') or q.get('first_ask')
        trigger = high * 1.01
        row = dict(tk=e['ticker'], day=at.date(), at=at, body=e.get('body_pct'), over=None if not ask else (trigger / ask - 1) * 100,
                   first=at.hour * 60 + at.minute < 246, played=bool(one), fill=None)
        for k, r in enumerate(one):
            if r['t'] < end:
                continue
            if r['t'] >= end + datetime.timedelta(minutes=15):
                break
            if r['h'] >= trigger:
                E = max(trigger, r['o'])
                if E <= trigger * 1.01:
                    pct, how, _ = bracket(one, k, E, 20.0, 10.0)
                    row['fill'] = dict(E=E, pct=pct, how=how, t=r['t'])
                break
        rows.append(row)
    days = sorted({r['day'] for r in rows if r['played']})
    print(f"{len(rows)} POPs the helper passed, 12-02 on ({', '.join(f'{d:%m-%d} {sum(r['day'] == d for r in rows)}' for d in sorted({r['day'] for r in rows}))}); "
          f"candles for {sum(r['played'] for r in rows)}; the POP candle's high in the log and in the candles agree on {same} of {checked}")

    def line(label, want):
        some = [r for r in rows if want(r)]
        played = [r for r in some if r['played']]
        taken, trs = set(), []
        for r in sorted((r for r in played if r['fill']), key=lambda r: r['fill']['t']):
            if (r['tk'], r['day']) not in taken:
                taken.add((r['tk'], r['day']))
                trs.append(r)
        net = [3 * r['fill']['pct'] - ls.fees(dict(E=r['fill']['E'], pct=r['fill']['pct'], how=r['fill']['how'], quarter=False), 300, ls.fixed) for r in trs]
        res = (f"{len(trs):>5} {100 * sum(x > 0 for x in net) / len(net):>4.0f}% {statistics.fmean(r['fill']['pct'] for r in trs):>+6.1f}% {sum(net):>+6.0f}$ {statistics.fmean(net):>+7.2f}"
               if trs else f"{0:>5}")
        print(f"  {label:<58}{len(some):>5} {len(played):>8} {sum(bool(r['fill']) for r in played):>6}   {res}")
    print(f"\n  {'':<58}{'POPs':>5} {'candles':>8} {'fill':>6}   {'trades':>5} {'win':>5} {'avg':>7} {'net':>7} {'a trade':>7}")
    line('every POP the helper passed', lambda r: True)
    line("the POP candle green (body over 0)", lambda r: r['body'] is not None and r['body'] > 0)
    line('…flat or red (body 0 or under)', lambda r: r['body'] is not None and r['body'] <= 0)
    line('the trigger up to 2% over the ask at the decision', lambda r: r['over'] is not None and r['over'] <= 2)
    line('…2% to 5% over it', lambda r: r['over'] is not None and 2 < r['over'] <= 5)
    line('…5% to 10% over it', lambda r: r['over'] is not None and 5 < r['over'] <= 10)
    line('…more than 10% over it', lambda r: r['over'] is not None and r['over'] > 10)
    line('…no ask in the log', lambda r: r['over'] is None)
    line('green AND the trigger no more than 5% over the ask', lambda r: r['body'] is not None and r['body'] > 0 and (r['over'] is None or r['over'] <= 5))
    line('…the rest (flat / red, or the trigger over 5% away)', lambda r: not (r['body'] is not None and r['body'] > 0 and (r['over'] is None or r['over'] <= 5)))
    line("the alert in the day's first two candles (04:00-04:06)", lambda r: r['first'])
    today = max(r['day'] for r in rows)
    some = [r for r in rows if r['day'] == today]
    print(f"\n  {today}: {len(some)} passed so far; flat or red {sum(r['body'] is not None and r['body'] <= 0 for r in some)}, "
          f"the trigger over 5% from the ask {sum(r['over'] is not None and r['over'] > 5 for r in some)}, either {sum((r['body'] is not None and r['body'] <= 0) or (r['over'] is not None and r['over'] > 5) for r in some)}")
    for r in some:
        over = '   ?' if r['over'] is None else f"{r['over']:+5.1f}%"
        print(f"    {r['at'].astimezone(datetime.timezone(datetime.timedelta(hours=5))):%H:%M} {r['tk']:<5} body {r['body'] if r['body'] is not None else '?':>6}  trigger over the ask {over}")


if __name__ == '__main__':
    main()
