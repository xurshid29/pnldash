"""The BK on 3-minute candles, bought only when the BK's candle closes above the basis: a replica on the helper's TWS candles.

The operator, 2026-12-02: "for BKs, what if 3m, basis 15, pop 10% and for any BK, enter only if the candle closes
above basis? For top gainers, if I measure this manually, it works very well" (JEM 12-01 on the 3m chart).

The script's POP and BACK at the touch (pinesim.simulate_pop, as bk_tf_study.py runs it) on 1-minute candles and
on 3-minute candles built from them, the same stock-days. Each BACK is judged by the helper's BK rule (a yellow POP,
the touch within 10 candles, its level under the POP's price, the POP's band no wider than 9.6%, the POP candle
green, the level $0.50 or more, inside the ranges; one BK a stock a day, five a range), or by a wider one, "any
BK": gray POPs too and no band limit (every other part kept). Then it is bought one of two ways:

  at the line   the helper's buy: at the level, inside the touch candle (bk_tf_study.py);
  at the close  only when the BK's candle closes above the basis (that candle's own basis, the line the chart
                draws there): a limit at that close + 0.5% placed as the candle ends, good for one minute
                (the next 1-minute candle: bought at its open when it opens at or under the limit, at the
                limit when it comes down to it, not at all when it stays above).

The exits, on 1-minute candles: the BK's (all the shares at +7%, the stop at -5%) or the POP's as set (a quarter
at +10%, the stop at -10% moved to the entry at +10%, the rest trailing 15% from +10%, 20% from +30%); 1%
slippage on a stop. "Several a stock" lets a stock trade again after its last trade has ended.

The day's gain at the buy (the day's high so far against the day before's regular-hours close, the script's
gainer test) splits the trades, the fair version of "top gainers": it is known at the time.

Usage: python3 -I -B bk_close_study.py <the helper's candles folder>
"""
import collections
import datetime
import glob
import json
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
from bk_tf_study import load, aggregate, minute_of, in_ranges, bracket, ET, TZ, RANGES, BAND_MAX, MIN_PRICE, PER_RANGE, SLIP  # noqa: E402
from pinesim import simulate_pop  # noqa: E402

LIMIT_PCT = 0.5
STEPS = ((10.0, 15.0), (30.0, 20.0))


def regular_closes(folder):
    """(ticker, NY day) → that day's last regular-hours close, from every file (a stock-day's own file may not hold the day before)."""
    out = {}
    for f in glob.glob(os.path.join(folder, '*', '*.json')):
        d = json.load(open(f))
        for c in d.get('candles') or []:
            t = datetime.datetime.fromtimestamp(c[0], ET)
            if 570 <= minute_of(t) < 960:
                key = (d['ticker'], t.date())
                if key not in out or t > out[key][0]:
                    out[key] = (t, c[4])
    return {k: v[1] for k, v in out.items()}


def prev_close(closes, tk, day):
    """The last regular-hours close of the stock's trading day before `day` in the files, or None (11-27: none saved)."""
    before = [d for (t, d) in closes if t == tk and d < day]
    return closes[(tk, max(before))] if before else None


def play_pop(one, j, E, at_open):
    """The POP's exit from a buy at E inside 1-minute candle j → (pct, how, exit time). Bought at the open: all of
    candle j is after the fill. Bought at the limit on the way down: only its close is asked against the stop."""
    stop, hi, size, banked = E * 0.9, E, 1.0, 0.0
    kind = lambda: 'stop' if stop < E * 0.9999 else ('stop at the entry' if stop <= E * 1.0001 else 'trailing stop')

    def moved(h):
        nonlocal stop, hi, size, banked
        if size == 1.0 and h >= E * 1.1:
            banked, size = 0.25 * 10, 0.75
        hi = max(hi, h)
        g = (hi / E - 1) * 100
        if g >= 10:
            stop = max(stop, E)
        trail = None
        for at, pct in STEPS:
            if g >= at - 1e-9:
                trail = pct
        if trail is not None:
            stop = max(stop, hi * (1 - trail / 100))

    start = j
    if not at_open:
        start = j + 1
        if one[j]['c'] <= stop:
            return banked + size * (stop * (1 - SLIP / 100) / E - 1) * 100, kind(), one[j]['t']
    for k in range(start, len(one)):
        if one[k]['l'] <= stop:
            px = min(stop, one[k]['o'])
            return banked + size * (px * (1 - SLIP / 100) / E - 1) * 100, kind(), one[k]['t']
        moved(one[k]['h'])
    return banked + size * (one[-1]['c'] / E - 1) * 100, 'open at the end', one[-1]['t']


def candidates(data, closes, minutes, p, any_bk, max_candles=10, green=True):
    """Every BACK that passes the rule → dicts with what both entries need."""
    out = []
    for (tk, day), rows in data.items():
        bars = aggregate(rows, minutes)
        alerts = simulate_pop(bars, p=p, back_at='touch', band=True, body=True)
        one = [r for r in rows if r['t'].date() == day]
        pc = prev_close(closes, tk, day)
        pop = None
        for a in alerts:
            if a['t'].date() != day:
                continue
            if a['kind'] == 'pop':
                pop = dict(a)
                continue
            if pop is None or (not any_bk and (a['weak'] or pop['weak'])):
                continue
            level = a['touched']
            if a['since'] > max_candles or not level < pop['close']:
                continue
            if not any_bk and (pop.get('bb_w') is None or pop['bb_w'] > BAND_MAX + 1e-9):
                continue
            # the green-POP rule (auto.backNeedGreenPop); green=False (12-02, "what if we remove it?") asks nothing of the body
            if green and (pop.get('body_pct') is None or not pop['body_pct'] > 0):
                continue
            if level < MIN_PRICE or not in_ranges(a['t']):
                continue
            out.append(dict(tk=tk, day=day, pop=pop, back=a, level=level, one=one, pc=pc,
                            end=a['t'] + datetime.timedelta(minutes=minutes)))
    return out


def fill(c, entry):
    """→ (1-minute candle, price, bought at the open) or None."""
    one = c['one']
    if entry == 'line':
        k = next((i for i, r in enumerate(one) if c['back']['t'] <= r['t'] < c['end'] and r['l'] <= c['level']), None)
        return None if k is None else (k, min(one[k]['o'], c['level']), one[k]['o'] <= c['level'])
    if not c['back']['close'] > c['back']['basis']:
        return None
    k = next((i for i, r in enumerate(one) if r['t'] >= c['end']), None)
    if k is None or one[k]['t'] > c['end'] + datetime.timedelta(minutes=1):
        return None
    limit = c['back']['close'] * (1 + LIMIT_PCT / 100)
    if one[k]['o'] <= limit:
        return k, one[k]['o'], True
    if one[k]['l'] <= limit:
        return k, limit, False
    return None


def gain_at(c, k):
    if not c['pc']:
        return None
    return (max(r['h'] for r in c['one'][:k + 1]) / c['pc'] - 1) * 100


def trades(cands, entry, exit_, several=False, gain_min=None, cap=True):
    """→ the trades. gain_min: the day's gain at the buy must be at least that (a rule, asked before the counts);
    cap=False lifts the five a range."""
    filled = []
    for c in cands:
        f = fill(c, entry)
        if f is None:
            continue
        g = gain_at(c, f[0])
        if gain_min is not None and (g is None or g < gain_min):
            continue
        filled.append(dict(c, k=f[0], E=f[1], at_open=f[2], gain=g))
    filled.sort(key=lambda c: c['one'][c['k']]['t'])
    busy, taken, per_range, out = {}, set(), collections.Counter(), []
    for c in filled:
        t = c['one'][c['k']]['t']
        key = (c['tk'], c['day'])
        rng = next(r for r in RANGES if r[0] <= minute_of(t) < r[1])
        if (key in taken and not several) or (key in busy and t <= busy[key]) or (cap and per_range[(c['day'], rng)] >= PER_RANGE):
            continue
        if exit_ == 'bk':
            pct, how, done = bracket(c['one'], c['k'], c['E'])
        else:
            pct, how, done = play_pop(c['one'], c['k'], c['E'], c['at_open'])
        taken.add(key)
        busy[key] = done
        per_range[(c['day'], rng)] += 1
        out.append(dict(c, pct=pct, how=how, out=done))
    return out


def line(label, trs, days):
    pct = sorted((t['pct'] for t in trs), reverse=True)
    if not pct:
        return f"  {label:<66}{0:>7}"
    per_day = ' / '.join(f"{sum(4 * t['pct'] for t in trs if t['day'] == d):+.0f}" for d in days)
    return (f"  {label:<66}{len(pct):>7} {100 * sum(x > 0 for x in pct) / len(pct):>5.0f}% {statistics.fmean(pct):>+7.2f}% "
            f"{statistics.median(pct):>+7.2f}% {sum(4 * x for x in pct):>+7.0f}$ {sum(4 * x for x in pct[2:]):>+8.0f}$   {per_day}")


def main():
    folder = sys.argv[1]
    data, closes = load(folder), regular_closes(folder)
    days = sorted({d for _, d in data})
    base = dict(len=15, up=10.0, tol=0.0, wait=20)
    print(f"{len(data)} stock-days on the helper's TWS candles, {days[0]} → {days[-1]}; basis 15, pop 10%, the BACK at the touch, "
          f"within 10 candles; played on 1-minute candles; $400 a trade before commission")
    print(f"  {'':<66}{'trades':>7} {'win':>6} {'avg':>8} {'median':>8} {'$400':>8} {'no best 2':>9}   " + ' / '.join(f'{d:%m-%d}' for d in days))
    cands = {(m, any_bk): candidates(data, closes, m, base, any_bk) for m in (1, 3) for any_bk in (False, True)}
    BK, POP = '+7/−5', "POP's exit"
    rows = (("1m, the helper's BKs, at the line, " + BK + " (as now)", 1, False, False, 'line', 'bk', None, True),
            ("3m, the helper's BKs, at the line, " + BK, 3, False, False, 'line', 'bk', None, True),
            ("3m, the helper's BKs, close > basis, " + BK, 3, False, False, 'close', 'bk', None, True),
            ("3m, the helper's BKs, close > basis, " + POP, 3, False, False, 'close', 'pop', None, True),
            ('', None, None, None, None, None, None, None),
            ("3m, any BK, at the line, " + BK, 3, True, True, 'line', 'bk', None, True),
            ("3m, any BK, at the line, " + POP, 3, True, True, 'line', 'pop', None, True),
            ("3m, any BK, close > basis, " + BK, 3, True, True, 'close', 'bk', None, True),
            ("3m, any BK, close > basis, " + POP, 3, True, True, 'close', 'pop', None, True),
            ("1m, any BK, at the line, " + BK, 1, True, True, 'line', 'bk', None, True),
            ("1m, any BK, at the line, " + POP, 1, True, True, 'line', 'pop', None, True),
            ("1m, any BK, close > basis, " + BK, 1, True, True, 'close', 'bk', None, True),
            ("1m, any BK, close > basis, " + POP, 1, True, True, 'close', 'pop', None, True),
            ('', None, None, None, None, None, None, None),
            ("3m, any BK, close > basis, " + POP + ", no range cap", 3, True, True, 'close', 'pop', None, False),
            ("3m, any BK, close > basis, " + BK + ", no range cap", 3, True, True, 'close', 'bk', None, False),
            ("3m, any BK, at the line, " + BK + ", no range cap", 3, True, True, 'line', 'bk', None, False),
            ('top gainers: the day up so far at the buy, asked first (11-27 has no close before it)',) + (None,) * 7)
    for gmin in (30, 50, 100):
        for entry, exit_ in (('close', 'pop'), ('close', 'bk'), ('line', 'bk')):
            rows += ((f"3m, any BK, day ≥ +{gmin}%, {'close > basis' if entry == 'close' else 'at the line'}, {POP if exit_ == 'pop' else BK}",
                      3, True, True, entry, exit_, gmin, True),)
    results = {}
    for label, m, any_bk, several, entry, exit_, gmin, cap in rows:
        if m is None:
            print(f"\n  {label}" if label else '')
            continue
        trs = trades(cands[(m, any_bk)], entry, exit_, several, gmin, cap)
        results[label] = trs
        print(line(label, trs, days))
    clk = lambda x: x.astimezone(TZ).strftime('%H:%M')
    for label in ("3m, any BK, close > basis, " + POP, "3m, any BK, close > basis, " + BK):
        print(f"\n  {label}: the trades one by one; times in Asia/Tashkent")
        for t in results[label]:
            pop, a = t['pop'], t['back']
            gain = '' if t['gain'] is None else f", day +{t['gain']:.0f}%"
            print(f"    {t['day']:%m-%d} {t['tk']:<6} POP {clk(pop['t'])} {'gray' if pop['weak'] else 'yellow'} {pop['close']:.4g} | "
                  f"bk {clk(a['t'])} touched {t['level']:.4g}, closed {a['close']:.4g} > basis {a['basis']:.4g} | "
                  f"bought {t['E']:.4g} at {clk(t['one'][t['k']]['t'])}{gain} | {t['how']} at {clk(t['out'])}: {t['pct']:+.1f}%")


if __name__ == '__main__':
    main()
