"""The helper's two channels together, by the timeframe of the alert that feeds them: a replica on the helper's TWS candles.

The operator, 2026-12-02, after bk_close_study.py: "we can't add 3rd tv alert, our subscription doesn't allow it. Maybe
we measure our POPs with 3min as well? Or, worse case, we compare current 1min POP and this new 3min BK results and if
BK is better drop the POP from helper?"

The POP channel as pop_tf_study.py plays it (the helper's POP rule, the buy stop +7%, the exit as set) and the BK
channel as bk_close_study.py plays it, side by side as the helper runs them (each its own counts), on:

  now              the 1-minute alert: 1m POPs, 1m BKs bought at the line, +7% / -5%;
  the alert on 3m  3m POPs (yellow, or gray too), 3m BKs after any POP whose candle closes above the basis,
                   bought at that close, the POP's exit;
  3m, BK only      the POP channel dropped;
  1m POP + 3m BK   what it would take a script that builds 3-minute candles inside the 1-minute alert.

Usage: python3 -I -B tf_switch_study.py <the helper's candles folder>
"""
import statistics
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import bk_close_study as bk  # noqa: E402
import bk_tf_study as bt  # noqa: E402
import pop_tf_study as pt  # noqa: E402


def line(label, trs, days):
    pct = sorted((t['pct'] for t in trs), reverse=True)
    if not pct:
        return f"  {label:<58}{0:>7}"
    per_day = ' / '.join(f"{sum(4 * t['pct'] for t in trs if t['day'] == d):+.0f}" for d in days)
    return (f"  {label:<58}{len(pct):>7} {100 * sum(x > 0 for x in pct) / len(pct):>5.0f}% {statistics.fmean(pct):>+7.2f}% "
            f"{sum(4 * x for x in pct):>+7.0f}$ {sum(4 * x for x in pct[2:]):>+8.0f}$ {sum(4 * x for x in pct[:2]):>+7.0f}$   {per_day}")


def main():
    folder = sys.argv[1]
    data, closes = bt.load(folder), bk.regular_closes(folder)
    days = sorted({d for _, d in data})
    base = dict(len=15, up=10.0, tol=0.0, wait=20)
    pop1 = pt.study(data, 1, base)[3]
    pop3 = pt.study(data, 3, base)[3]
    pop3_any = pt.study(data, 3, base, any_pop=True)[3]
    pop3_any10 = pt.study(data, 3, base, any_pop=True, ran_min=10.0)[3]
    bk1 = bt.study(data, 1, base, 10)[3]
    bk3 = bk.trades(bk.candidates(data, closes, 3, base, True), 'close', 'pop', several=True)
    for t in pop1 + pop3 + pop3_any + pop3_any10 + bk1 + bk3:
        t.setdefault('day', t['day'])
    print(f"{len(data)} stock-days on the helper's TWS candles, {days[0]} → {days[-1]}; basis 15, pop 10%; $400 a trade before commission")
    print(f"  {'':<58}{'trades':>7} {'win':>6} {'avg':>8} {'$400':>8} {'no best 2':>9} {'best 2':>7}   " + ' / '.join(f'{d:%m-%d}' for d in days))
    print("\n  each channel")
    for label, trs in (("POP 1m, the helper's rule (now)", pop1),
                       ("POP 3m, the helper's rule (yellow, ran ≥ 12%)", pop3),
                       ("POP 3m, gray POPs too, ran ≥ 12%", pop3_any),
                       ("POP 3m, gray POPs too, any ran", pop3_any10),
                       ("BK 1m, the helper's rule, at the line, +7/−5 (now)", bk1),
                       ("BK 3m, any BK, close > basis, the POP's exit", bk3)):
        print(line(label, trs, days))
    print("\n  the helper, both channels")
    for label, trs in (("now: the 1m alert, POP + BK", pop1 + bk1),
                       ("the alert on 3m: POP (yellow) + the new BK", pop3 + bk3),
                       ("the alert on 3m: POP (gray too) + the new BK", pop3_any + bk3),
                       ("the alert on 3m: the new BK only, no POPs", bk3),
                       ("1m POP + 3m BK (the script builds 3m in the 1m alert)", pop1 + bk3)):
        print(line(label, trs, days))
    # 12-02, after the alert moved to 3m: "Another measurement, same BK rules, only 12% basis instead of 15%" (the basis's
    # length, shared by the POP and the BACK; the pop's size beside it in case that was meant)
    print("\n  the 3m alert's basis and pop (both channels change with them)")
    for name, q in (("basis 15, pop 10% (as set)", base), ("basis 12, pop 10%", dict(base, len=12)),
                    ("basis 15, pop 12%", dict(base, up=12.0)), ("basis 12, pop 12%", dict(base, len=12, up=12.0))):
        b = bk.trades(bk.candidates(data, closes, 3, q, True), 'close', 'pop', several=True)
        po = pt.study(data, 3, q)[3]
        for part, trs in (('BK', b), ('POP', po), ('both', b + po)):
            print(line(f"{name}: {part}", trs, days))
    clk = lambda x: x.astimezone(bt.TZ).strftime('%H:%M')
    print("\n  POP 3m, the helper's rule: the trades one by one; times in Asia/Tashkent")
    for t in pop3:
        pop = t['pop']
        print(f"    {t['day']:%m-%d} {t['tk']:<6} POP {clk(pop['t'])} closed {pop['close']:.4g} at {clk(t['sent'])} (ran {pop['ran_pct']:.1f}%) | "
              f"bought {t['E']:.4g} at {clk(t['one'][t['j']]['t'])} | {t['how']} at {clk(t['out'])}: {t['pct']:+.1f}%")


if __name__ == '__main__':
    main()
