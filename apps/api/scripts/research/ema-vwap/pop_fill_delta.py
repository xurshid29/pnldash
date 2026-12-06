"""The delta of the candle a POP's buy fills in, as it stands when the buy fills and when the candle closes.

The operator, 2026-12-06: "The red delta must be for the candle which we're entering, not for the candle where POP mark
drawn." From the helper's 5-second candles (pop_fine_delta_study.py's loader and buy): for each fill, the 3-minute
candle's delta from 5-second slices before the fill's slice, with it, and at the candle's close, beside the plan's result.

Usage: python3 -I -B pop_fill_delta.py <the helper's logs folder>
"""
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pop_fine_delta_study as f
alerts = f.load(sys.argv[1])
rows = []
for a in alerts:
    b = f.buy(a)
    if b is None: continue
    j, E, base = b
    bars = a['bars']; s5 = f.signs([(x[1], x[4]) for x in bars])
    start = bars[j][0] // f.BAR * f.BAR
    idx = [i for i, x in enumerate(bars) if x[0] // f.BAR * f.BAR == start]
    before = sum(s5[i] * bars[i][5] for i in idx if i < j)
    at = before + s5[j] * bars[j][5]
    final = sum(s5[i] * bars[i][5] for i in idx)
    vol = sum(bars[i][5] for i in idx) or 1
    pct, how = f.play(a, j, E, base)
    rows.append((a['day'], a['tk'], bars[j][0] - start, before, at, final, vol, pct, how))
print(f"{len(alerts)} POP hours, {len(rows)} fills (5-second candles); the fill candle's delta from 5-second slices")
print(f"  {'':<16}{'sec into candle':>15} {'delta before the fill':>22} {'with the fill slice':>20} {'at the close':>13}   the plan")
for d, tk, sec, b, a_, fin, vol, pct, how in rows:
    col = lambda x: f"{'red' if x < 0 else 'green' if x > 0 else 'flat':>5} {100 * x / vol:>+5.0f}%"
    print(f"  {d} {tk:<5}{sec:>15} {col(b):>22} {col(a_):>20} {col(fin):>13}   {pct:+6.1f}% {how}")
n = len(rows)
print(f"  red before the fill: {sum(r[3] < 0 for r in rows)} of {n}; red with the fill slice: {sum(r[4] < 0 for r in rows)}; red at the close: {sum(r[5] < 0 for r in rows)}")
print(f"  closed red: avg {statistics.fmean([r[7] for r in rows if r[5] < 0] or [0]):+.1f}% ({sum(r[5] < 0 for r in rows)}); closed green: avg {statistics.fmean([r[7] for r in rows if r[5] >= 0] or [0]):+.1f}% ({sum(r[5] >= 0 for r in rows)})")
