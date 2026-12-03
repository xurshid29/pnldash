"""Buying the break of the session's high on the day's top gainers, after a pullback: the helper's TWS candles.

The operator, 2026-12-03, with EZGO 12-02 (its highs near 2.89 and 4.22 broken after pullbacks) and TWG (3.50, 5.45):
"For only top gainers of the session, can we measure entering the breakouts of the session high".

On each stock-day's one-minute candles from 04:00 New York: the session's high is the day's highest high so far. Once
the price has pulled back from it by at least P% (the lowest low since that high) and at least 3 minutes have passed, a
buy stop waits B% over it; a candle that reaches it buys at the stop (at its open when it opens over it; not at all when it
opens more than 1% over it). The new high it makes starts the next round. One trade of a stock at a time; a stock may
trade again after its trade has ended. "Top gainer" = the session's high at least G% over the day before's regular close
(TWS's own close where the files hold the day before; else Yahoo's daily close, used only when it agrees with the day's
prices within a factor of 5).

The exit: the POP's as set (a quarter at +10%, the stop −10% to the entry at +10%, the rest trailing 15% from +10% and 20%
from +30%), or the same with the first stop at −5%; 1% slippage on a stop; a trade still open at the file's end is valued
at its last candle. $400 a trade; net = after research/ema-vwap/floor_study.py's commission estimate. The helper's hours:
04:00–05:00 and 07:00–16:00 New York.

Usage: python3 -I -B session_high_study.py <the helper's candles folder>
"""
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import bk_close_study as bk  # noqa: E402
import bk_vwap_study as bv  # noqa: E402
import floor_study as fs  # noqa: E402
import pop_tf_study as pt  # noqa: E402
from bk_tf_study import load, minute_of, TZ  # noqa: E402

HOURS = ((240, 300), (420, 960))
MIN_GAP = 3                     # minutes between the high and its break


def prev_close(closes, tk, day, one):
    pc = bk.prev_close(closes, tk, day)
    if pc is None:
        daily = bv.daily(tk)
        before = [d for d in daily if d < day]
        if before:
            pc = daily[max(before)][2]
    first = one[0]['o'] if one else None
    if pc is None or first is None or not (0.2 <= first / pc <= 5):
        return None
    return pc


def signals(one, pc, pull, buf):
    """→ the breaks: (candle, fill price, the high broken, its gain over pc %, the pullback's low)."""
    out = []
    hi = hi_k = low = None
    k = 0
    while k < len(one):
        r = one[k]
        if minute_of(r['t']) < 240:
            k += 1
            continue
        if hi is not None and low is not None and (hi - low) / hi * 100 >= pull - 1e-9 and k - hi_k >= MIN_GAP:
            level = hi * (1 + buf / 100)
            if r['h'] >= level:
                px = max(level, r['o'])
                if px <= level * 1.01:
                    out.append(dict(k=k, E=px, hi=hi, gain=None if pc is None else (hi / pc - 1) * 100, low=low))
                hi, hi_k, low = r['h'], k, None        # the break's own high starts the next round
                k += 1
                continue
        if hi is None or r['h'] > hi:
            hi, hi_k, low = r['h'], k, None
        else:
            low = r['l'] if low is None else min(low, r['l'])
        k += 1
    return out


def trades(data, closes, pull, buf, gain_min, sl, hours_only):
    out = []
    for (tk, day), rows in data.items():
        one = [r for r in rows if r['t'].date() == day]
        if not one:
            continue
        pc = prev_close(closes, tk, day, one)
        busy_until = None
        for s in signals(one, pc, pull, buf):
            t = one[s['k']]['t']
            if busy_until is not None and t <= busy_until:
                continue
            if gain_min is not None and (s['gain'] is None or s['gain'] < gain_min):
                continue
            if hours_only and not any(lo <= minute_of(t) < hi for lo, hi in HOURS):
                continue
            if s['E'] < pt.MIN_PRICE:
                continue
            pt.SL = sl
            pct, how, done, quarter = pt.play(one, s['k'], s['E'])
            pt.SL = 10.0
            busy_until = done
            out.append(dict(tk=tk, day=day, t=t, E=s['E'], hi=s['hi'], gain=s['gain'], low=s['low'], pct=pct, how=how, out=done, quarter=quarter))
    return out


def main():
    folder = sys.argv[1]
    data, closes = load(folder), bk.regular_closes(folder)
    days = sorted({d for _, d in data})
    print(f"{len(data)} stock-days, {days[0]} → {days[-1]}; the break of the session's high after a pullback; $400 a trade")
    head = (f"  {'':<52}{'trades':>6} {'win':>5} {'avg':>7} {'gross':>7} {'no best 2':>9} {'net':>7} {'days +':>6}   "
            + ' / '.join(f'{d:%m-%d}' for d in days))

    def row(label, trs):
        if not trs:
            return f'  {label:<52}{0:>6}'
        p = sorted((t['pct'] for t in trs), reverse=True)
        per = [sum(4 * t['pct'] for t in trs if t['day'] == d) for d in days]
        return (f"  {label:<52}{len(p):>6} {100 * sum(x > 0 for x in p) / len(p):>4.0f}% {statistics.fmean(p):>+6.2f}% "
                f"{sum(4 * x for x in p):>+6.0f}$ {sum(4 * x for x in p[2:]):>+8.0f}$ {sum(4 * fs.net(t) for t in trs):>+6.0f}$ "
                f"{sum(x > 0 for x in per):>3}/{len(days)}   " + ' / '.join(f'{x:+.0f}' for x in per))

    for hours_only, hl in ((True, "in the helper's hours"), (False, 'any hour, 04:00–20:00')):
        print(f'\n{hl}; the stop 0.5% over the high, the POP\'s exit')
        print(head)
        for gain in (None, 20, 50, 100):
            for pull in (10, 20, 30):
                g = 'any gain' if gain is None else f'day high >= +{gain}%'
                print(row(f'{g}, pullback >= {pull}%', trades(data, closes, pull, 0.5, gain, 10.0, hours_only)))
            print()
    print("in the helper's hours, day high >= +50%, pullback >= 20%: the stop's place and the exit's first stop")
    print(head)
    for buf in (0.0, 0.5, 1.0, 2.0):
        for sl in (10.0, 5.0):
            print(row(f'over the high +{buf:g}%, first stop -{sl:g}%', trades(data, closes, 20, buf, 50, sl, True)))
    best = trades(data, closes, 20, 0.5, 50, 10.0, True)
    clk = lambda x: x.astimezone(TZ).strftime('%H:%M')
    print("\n  in the helper's hours, day high >= +50%, pullback >= 20%, +0.5%: the trades one by one; times in Asia/Tashkent")
    for t in best:
        print(f"    {t['day']:%m-%d} {t['tk']:<5} the high {t['hi']:.4g} (day +{t['gain']:.0f}%) broken at {clk(t['t'])} after a pullback to "
              f"{t['low']:.4g} (−{(1 - t['low'] / t['hi']) * 100:.0f}%) | bought {t['E']:.4g} | {t['how']} at {clk(t['out'])}: {t['pct']:+.1f}%")


if __name__ == '__main__':
    main()
