"""rvol-delta.pine's diamonds: after a busy candle sold hard against five minutes of net buying, what does the price do?

The operator, 2026-12-09, with the indicator under a 1-minute chart of NIVF: a red diamond at 15:31 while the price held
0.65, the 5-minute line red from there on, and from 15:39 a fall to 0.45. One chart. This asks it of every hour of
5-second candles the helper has saved (logs/candles-5s/: TWS, trades, every session, an hour around each POP it bought
or would have bought).

The indicator's rule on those candles, with two stand-ins: the slices are 5 seconds (the indicator's default is 1), and
"hot" is the top fifth of the file's one-minute candles by volume and of its 5-minute sums (the files hold no average
day to take a percent of). A slice counts whole as bought or sold by its close against the slice before (v4).

  red diamond     a busy candle whose net is sold by at least 30% of its own volume, while the 5 minutes before it
                  were net bought and the 5-minute volume is hot; one a turn (the indicator's own state).
  green diamond   the mirror.
  beside them     every busy candle in the same hot stretch with the same 5 minutes before it (net bought for the
                  red one's row, net sold for the green one's) that is NOT sold (bought) that hard: what the price did
                  after an ordinary busy candle in the same place.

For each: the close of that candle → the close 3, 5 and 10 minutes later, the worst low and the best high on the way.
Then the pane's two plain readings on every hot candle: its own net share, and the 5 minutes' net share up to it.

Usage: python3 -I -B delta_turn_study.py <the helper's logs folder> [--share 30]
"""
import argparse
import collections
import glob
import json
import os
import statistics


def bars(path):
    prev_c, prev_s = None, 0
    out = collections.OrderedDict()
    for t, o, h, l, c, v, n in json.load(open(path))['candles']:
        if v <= 0:
            continue
        s = (1 if c > prev_c else -1 if c < prev_c else 0) if prev_c is not None else 0
        if s == 0:
            s = 1 if c > o else -1 if c < o else prev_s
        m = out.setdefault(t // 60 * 60, dict(t=t // 60 * 60, o=o, h=h, l=l, c=c, v=0.0, d=0.0))
        m['h'], m['l'], m['c'] = max(m['h'], h), min(m['l'], l), c
        m['v'] += v
        m['d'] += s * v
        prev_c, prev_s = c, s
    return list(out.values())


def after(bs, i, minutes):
    """→ (% to the close `minutes` later, the worst low %, the best high %), or None when the file ends first."""
    end = bs[i]['t'] + minutes * 60
    later = [b for b in bs[i + 1:] if b['t'] <= end]
    if not later or bs[-1]['t'] < end:
        return None
    c = bs[i]['c']
    return (later[-1]['c'] / c - 1) * 100, (min(b['l'] for b in later) / c - 1) * 100, (max(b['h'] for b in later) / c - 1) * 100


BUCKETS = ('sold 30%+', 'sold 10-30%', 'within 10%', 'bought 10-30%', 'bought 30%+')


def bucket(share):
    return BUCKETS[0] if share <= -30 else BUCKETS[1] if share <= -10 else BUCKETS[2] if share < 10 else BUCKETS[3] if share < 30 else BUCKETS[4]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs')
    ap.add_argument('--share', type=float, default=30.0)
    args = ap.parse_args()
    groups = collections.defaultdict(list)
    files = 0
    for f in sorted(glob.glob(os.path.join(args.logs, 'candles-5s', '*', '*.json'))):
        bs = bars(f)
        if len(bs) < 20:
            continue
        files += 1
        vols = sorted(b['v'] for b in bs)
        busy = vols[int(len(vols) * 0.8)]
        by_t = {b['t']: b for b in bs}
        def five(b, back=0):
            xs = [by_t.get(b['t'] - 60 * (k + back)) for k in range(5)]
            return [x for x in xs if x is not None]
        sums = sorted(sum(x['v'] for x in five(b)) for b in bs)
        hot5 = sums[int(len(sums) * 0.8)]
        turned, crossed, mark = 0, False, None
        for i, b in enumerate(bs):
            before = five(b, 1)
            led = sum(x['d'] for x in before)
            if turned:
                if (turned == -1 and led < 0) or (turned == 1 and led > 0):
                    crossed = True
                elif crossed and ((turned == -1 and led > 0) or (turned == 1 and led < 0)):
                    turned = 0
                elif not crossed and (b['t'] - mark) >= 600:
                    turned = 0
            is_hot = b['v'] >= busy and sum(x['v'] for x in five(b)) >= hot5
            share = b['d'] / b['v'] * 100
            key = None
            if is_hot and led > 0:
                if share <= -args.share and turned != -1:
                    key, turned, crossed, mark = 'red', -1, False, b['t']
                elif share > -args.share:
                    key = 'beside red'
            elif is_hot and led < 0:
                if share >= args.share and turned != 1:
                    key, turned, crossed, mark = 'green', 1, False, b['t']
                elif share < args.share:
                    key = 'beside green'
            if key:
                groups[key].append({m: after(bs, i, m) for m in (3, 5, 10)})
            if is_hot:
                vol5 = sum(x['v'] for x in five(b))
                share5 = sum(x['d'] for x in five(b)) / vol5 * 100 if vol5 > 0 else 0.0
                fwd = {m: after(bs, i, m) for m in (3, 5, 10)}
                groups['candle ' + bucket(share)].append(fwd)
                groups['five ' + bucket(share5)].append(fwd)
    print(f"{files} hours of 5-second candles; a diamond = a busy candle whose net is {args.share:g}% of its volume against the side that led the 5 minutes before")
    print(f"  {'':<34}{'n':>5}   " + '   '.join(f"{f'after {m} min: median / mean / went down':<40}" for m in (3, 5, 10)) + '   worst low, best high in 10 min (median)')
    for key, name in (('red', 'RED diamond (sellers took over)'), ('beside red', '  other busy candles there'), ('green', 'GREEN diamond (buyers took over)'), ('beside green', '  other busy candles there')):
        g = groups[key]
        cells = []
        for m in (3, 5, 10):
            xs = [x[m][0] for x in g if x[m] is not None]
            cells.append((f"{statistics.median(xs):>+5.1f}% / {statistics.mean(xs):>+5.1f}% / {100 * sum(x < 0 for x in xs) / len(xs):>3.0f}%  (n {len(xs)})" if xs else 'none').ljust(40))
        ten = [x[10] for x in g if x[10] is not None]
        tail = f"{statistics.median(x[1] for x in ten):+.1f}%, {statistics.median(x[2] for x in ten):+.1f}%" if ten else ''
        print(f"  {name:<34}{len(g):>5}   " + '   '.join(cells) + '   ' + tail)
    # The pane's two plain readings on every hot candle: the candle's own net share, and the 5 minutes' (the line).
    for kind, title in (('candle', "every hot candle by its own net share (the candle on the column)"), ('five', "every hot candle by the 5 minutes' net share up to it (the line)")):
        print(f"\n  {title}")
        for bk in BUCKETS:
            g = groups[f'{kind} {bk}']
            cells = []
            for m in (3, 5, 10):
                xs = [x[m][0] for x in g if x[m] is not None]
                cells.append((f"{statistics.median(xs):>+5.1f}% / {statistics.mean(xs):>+5.1f}% / {100 * sum(x < 0 for x in xs) / len(xs):>3.0f}%  (n {len(xs)})" if xs else 'none').ljust(40))
            print(f"  {'  ' + bk:<34}{len(g):>5}   " + '   '.join(cells))


if __name__ == '__main__':
    main()
