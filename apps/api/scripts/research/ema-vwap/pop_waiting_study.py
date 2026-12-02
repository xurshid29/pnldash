"""The POP channel's "at most 5 buys waiting at once" against "place every POP, count the fills": a replica.

The operator, 2026-12-02, on the first 3-minute morning (BYAH skipped "5 buys are waiting already"): "Isn't it better
to apply any matched one but count only which gets filled first? Because, while we are waiting to buy those 5 ones,
other opportunities just get passed, no?"

The POPs of pop_tf_study.py (the script's POP replayed on the helper's TWS candles, 1m or built into 3m; the helper's
rule: yellow, ran >= 12%, $0.50 and over, the ranges), each a buy stop 7% over its close good for 5 minutes, played on
1-minute candles under the exit as set. Then the helper's counting, minute by minute in the order things happen:

  a POP gets a buy unless its range has had its 5 fills, its stock has filled today or has a buy waiting, or
  `waiting` buys already wait (a buy waits from its POP until it fills or its 5 minutes end);
  a buy that fills is a trade of its range; at a range's 5th fill the range's other waiting buys are cancelled.

`waiting` 5 is the helper as set; no limit is the operator's question. Under no limit, the fills in the very minute of a
range's 5th (which the helper could not cancel in time) are counted apart as the overshoot.

Usage: python3 -I -B pop_waiting_study.py <the helper's candles folder>
"""
import collections
import datetime
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
from bk_tf_study import load, aggregate, minute_of, TZ  # noqa: E402
from pinesim import simulate_pop  # noqa: E402
import pop_tf_study as pt  # noqa: E402

VALID = datetime.timedelta(minutes=pt.VALID)


def pops(data, minutes, p):
    """Every POP the helper's rule takes → dicts with its buy: the fill (candle, price) or None."""
    out = []
    for (tk, day), rows in data.items():
        one = [r for r in rows if r['t'].date() == day]
        for a in simulate_pop(aggregate(rows, minutes), p=p, back_at='touch', band=True, body=True):
            if a['kind'] != 'pop' or a['weak'] or a['t'].date() != day:
                continue
            sent = a['t'] + datetime.timedelta(minutes=minutes)
            if a['ran_pct'] is None or a['ran_pct'] < pt.RAN_MIN - 1e-9 or a['close'] < pt.MIN_PRICE:
                continue
            rng = next((r for r in pt.RANGES if r[0] <= minute_of(sent) < r[1]), None)
            if rng is None:
                continue
            k0 = next((i for i, r in enumerate(one) if r['t'] >= sent), None)
            e = None if k0 is None else pt.enter(one, k0, a['close'])
            fill_t = None if e is None else one[e[0]]['t']
            out.append(dict(tk=tk, day=day, pop=a, sent=sent, rng=rng, one=one, fill=e, fill_t=fill_t))
    return sorted(out, key=lambda c: (c['sent'], c['tk']))


def run(cands, waiting):
    """The helper's counting with at most `waiting` buys waiting (None = no limit) → (trades, skipped for a slot, overshoot)."""
    events = []
    for i, c in enumerate(cands):
        events.append((c['sent'], 0, i))                           # the POP arrives
        if c['fill_t'] is not None:
            events.append((max(c['fill_t'], c['sent']), 1, i))      # its buy would fill (in that minute)
    events.sort()
    placed, live, filled_tk = set(), set(), set()
    fills = collections.Counter()                                   # (day, range) → fills
    full_at = {}                                                    # (day, range) → the minute of its 5th fill
    trades, slot_skips, over = [], 0, []
    for when, kind, i in events:
        c = cands[i]
        key = (c['day'], c['rng'])
        # buys whose five minutes are over stop waiting
        for j in [j for j in live if cands[j]['sent'] + VALID <= when]:
            live.discard(j)
        if kind == 0:
            if fills[key] >= pt.PER_RANGE or (c['tk'], c['day']) in filled_tk or any(cands[j]['tk'] == c['tk'] and cands[j]['day'] == c['day'] for j in live):
                continue
            if waiting is not None and len(live) >= waiting:
                slot_skips += 1
                continue
            placed.add(i)
            live.add(i)
        elif i in live:
            live.discard(i)
            if fills[key] >= pt.PER_RANGE:
                if full_at.get(key) == when:
                    over.append(c)                                   # same minute as the 5th: too fast to cancel
                continue
            fills[key] += 1
            filled_tk.add((c['tk'], c['day']))
            pct, how, out, quarter = pt.play(c['one'], c['fill'][0], c['fill'][1])
            trades.append(dict(c, pct=pct, how=how, quarter=quarter))
            if fills[key] >= pt.PER_RANGE:
                full_at[key] = when
                for j in [j for j in live if (cands[j]['day'], cands[j]['rng']) == key]:
                    live.discard(j)                                  # the range is full: its waiting buys are cancelled
    for c in over:
        c['pct'] = pt.play(c['one'], c['fill'][0], c['fill'][1])[0]
    return trades, slot_skips, over


def line(label, trs, skips, over, days):
    pct = sorted((t['pct'] for t in trs), reverse=True)
    per = ' / '.join(f"{sum(4 * t['pct'] for t in trs if t['day'] == d):+.0f}" for d in days)
    o = f"{len(over)} ({sum(4 * c['pct'] for c in over):+.0f}$)" if over else '0'
    return (f"  {label:<34}{len(pct):>6} {100 * sum(x > 0 for x in pct) / len(pct):>5.0f}% {statistics.fmean(pct):>+7.2f}% "
            f"{sum(4 * x for x in pct):>+7.0f}$ {sum(4 * x for x in pct[2:]):>+8.0f}$ {skips:>8} {o:>14}   {per}")


def main():
    data = load(sys.argv[1])
    days = sorted({d for _, d in data})
    base = dict(len=15, up=10.0, tol=0.0, wait=20)
    print(f"{len(data)} stock-days, {days[0]} → {days[-1]}; the helper's POP rule and exit; $400 a trade before commission")
    for minutes in (1, 3):
        cands = pops(data, minutes, base)
        same = collections.Counter((c['day'], c['sent']) for c in cands)
        print(f"\n{minutes}m candles: {len(cands)} POPs the rule takes, {sum(c['fill'] is not None for c in cands)} of whose buys would fill; "
              f"the most at one candle's close: {max(same.values())}")
        print(f"  {'':<34}{'trades':>6} {'win':>6} {'avg':>8} {'$400':>8} {'no best 2':>9} {'no slot':>8} {'overshoot':>14}   "
              + ' / '.join(f'{d:%m-%d}' for d in days))
        for label, w in (("at most 5 waiting (as set)", 5), ("at most 10 waiting", 10), ("no limit (fills counted)", None)):
            print(line(label, *run(cands, w), days))


if __name__ == '__main__':
    main()
