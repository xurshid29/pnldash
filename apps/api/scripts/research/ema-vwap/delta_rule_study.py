"""How a slice of seconds is counted as bought or sold: which rule reads a busy minute's direction best?

The operator, 2026-12-09, of rvol-delta.pine's pane under a 1-minute chart of NIVF: a minute in which the price rose
12% on its heaviest volume was drawn as a sliver (a net of about 2% of the volume): "is it ok that green column is too
small against the big grey column?"

The indicator cannot see which side of the bid and ask a trade hit. It counts each slice of seconds whole as bought or
as sold. Three rules, on the helper's saved 5-second candles (TWS, trades, every session; an hour around each POP the
helper bought or would have bought: logs/candles-5s/), each minute's delta as a share of the minute's volume:

  own open       the slice's close against its own open; a flat one by its close against the slice before, then as the
                 slice before went. TradingView's own CVD, volume-delta-seconds.pine, rvol-delta.pine v1-v3.
  slice before   the slice's close against the close of the slice before; a flat one by its own close against its open,
                 then as the slice before went. rvol-delta.pine since v4.
  range          the slice's volume split by where its close sits between its low and its high (the last close taken
                 into the range), not all one way.

There is no true side to grade against. What is asked is whether a busy minute that moved hard shows on the side it
moved to, and how often it shows next to nothing ("under 10%"). A minute is busy when it is in the top fifth of its
file's minutes by volume. The slices here are 5 seconds; the indicator's are 1 second by default, where more slices hold
a single trade and the two first rules say the same of those, so the gap between them is probably smaller there.

Usage: python3 -I -B delta_rule_study.py <the helper's logs folder>
"""
import collections
import glob
import json
import os
import statistics
import sys

RULES = (('oc', 'own open'), ('cc', 'slice before'), ('rg', 'range'))


def minutes(path):
    """→ the file's one-minute candles with each rule's delta, from its 5-second candles that traded."""
    prev_c, prev_a, prev_b = None, 0, 0
    out = collections.OrderedDict()
    for t, o, h, l, c, v, n in json.load(open(path))['candles']:
        if v <= 0:
            continue
        a = 1 if c > o else -1 if c < o else 0
        if a == 0:
            a = (1 if c > prev_c else -1 if c < prev_c else prev_a) if prev_c is not None else prev_a
        b = (1 if c > prev_c else -1 if c < prev_c else 0) if prev_c is not None else 0
        if b == 0:
            b = 1 if c > o else -1 if c < o else prev_b
        lo, hi = (min(l, prev_c), max(h, prev_c)) if prev_c is not None else (l, h)
        r = (c - lo) / (hi - lo) * 2 - 1 if hi > lo else a
        m = out.setdefault(t // 60 * 60, dict(o=o, c=c, v=0.0, oc=0.0, cc=0.0, rg=0.0, n=0, s=0, before=prev_c))
        m['c'] = c
        m['v'] += v
        m['oc'] += a * v
        m['cc'] += b * v
        m['rg'] += r * v
        m['n'] += n
        m['s'] += 1
        prev_c, prev_a, prev_b = c, a, b
    return out


def corr(a, b):
    ma, mb = statistics.mean(a), statistics.mean(b)
    den = (sum((x - ma) ** 2 for x in a) * sum((y - mb) ** 2 for y in b)) ** 0.5
    return sum((x - ma) * (y - mb) for x, y in zip(a, b)) / den if den else float('nan')


def main():
    logs = sys.argv[1]
    rows, files = [], 0
    for f in sorted(glob.glob(os.path.join(logs, 'candles-5s', '*', '*.json'))):
        mins = minutes(f)
        vols = sorted(m['v'] for m in mins.values())
        if len(vols) < 20:
            continue
        files += 1
        busy = vols[int(len(vols) * 0.8)]
        for m in mins.values():
            if m['v'] < busy:
                continue
            base = m['before'] if m['before'] else m['o']
            rows.append(dict(ret=(m['c'] / base - 1) * 100, s=m['s'], n=m['n'], **{k: m[k] / m['v'] * 100 for k, _ in RULES}))
    print(f"{len(rows)} busy one-minute candles (the top fifth by volume of each of {files} files of 5-second candles); "
          f"median {statistics.median(r['s'] for r in rows):.0f} slices and {statistics.median(r['n'] for r in rows):.0f} trades a minute")
    print(f"  {'the minute moved':<22}{'n':>5}   " + '   '.join(f"{lab + ': median / right side / under 10%':<44}" for _, lab in RULES))
    for name, lo, hi, sign in (('up 5% or more', 5, 1e9, 1), ('up 2% to 5%', 2, 5, 1), ('within 0.5%', -0.5, 0.5, 1), ('down 2% to 5%', -5, -2, -1), ('down 5% or more', -1e9, -5, -1)):
        xs = [r for r in rows if lo <= r['ret'] < hi] if name != 'within 0.5%' else [r for r in rows if abs(r['ret']) <= 0.5]
        cells = []
        for k, _ in RULES:
            vals = [r[k] * sign for r in xs]
            cells.append(f"{statistics.median(vals):>+5.0f}% / {100 * sum(v > 0 for v in vals) / len(vals):>3.0f}% / {100 * sum(abs(v) < 10 for v in vals) / len(vals):>3.0f}%".ljust(44))
        print(f"  {name:<22}{len(xs):>5}   " + '   '.join(cells))
    clip = lambda x: max(-10.0, min(10.0, x))
    print("  the share against the minute's move (clipped at ±10%), correlation: "
          + ', '.join(f"{lab} {corr([r[k] for r in rows], [clip(r['ret']) for r in rows]):.2f}" for k, lab in RULES))


if __name__ == '__main__':
    main()
