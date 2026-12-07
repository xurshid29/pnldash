"""Cutting a POP trade before its stop: which sign that the stock is turning down is worth selling on?

The operator, 2026-12-04, with PAVS and EHGO (bought, then straight down to the stop) and LICN (ran) of the day before on
the 3-minute chart with MACD and RSI: "we need to cut the loss as earlier as possible if it's needed. Somehow, after we
enter as usual, we need to identify the stock is going to move down, maybe checking the volume information, bb, or macd,
or rsi, or atr, or whatever will help to identify it, even if the stoploss is sitting at the -10%".

The POPs and the buy as the helper runs them (3-minute candles, pop 10%, the 12% rule, yellow, $0.50 and over, one range
04:00-16:00 New York, a buy stop 1% over the POP candle's high for 15 minutes, one trade a stock a day) and the exit as
set (all the shares at +20%, the stop at -10%). The same trades under each early exit, played on one-minute candles: in
a candle the stop is asked first, then the target; then, at that candle's close, the early exit's sign: when it shows,
the shares are sold at the next one-minute candle's open (1% slippage, as on a stop). The signs:

  a tighter stop        -5%, -7%, or 1 / 1.5 / 2 ATR(14 of the 3m candles) under the buy when that is tighter than -10%;
  time                  N minutes after the buy the last close is not over the buy: sold;
  the breakout failed   a 1m (or 3m) close back under the POP candle's high, the level whose break was bought;
  under the buy         the first 3m candle that closes under the buy's price;
  basis / VWAP          a 3m close under the script's basis (SMA 15 of 3m closes) / under the session VWAP;
  MACD (12 26 9, 3m)    the line closes under its signal; or the histogram falls two candles running;
  RSI (14, 3m)          closes under 50; or closes under its own SMA 14;
  Bollinger (20 2, 3m)  a close under the middle line; or back under the upper line after a close over it;
  volume                a red 3m candle on at least the POP candle's volume; or on at least twice the average of the
                        five candles before it.
"…, in loss" = the sign counts only while the last close is under the buy's price.

For each: the plan's result (5 a day by the fills) and every fill's; of the trades the stop took as set, how many the
sign sold first and at what; of the trades that reached +20% as set, how many it sold before that. $300 a trade, net
after research/ema-vwap/floor_study.py's commission estimate.

`--own` keeps only the stock-days whose file is in that day's own folder (the stock had a real alert that day; a file
also holds the trading day before, and those stock-days are of stocks picked by what they did the day after). `--pess`
counts the low of the buy's own one-minute candle as after the buy; `--slip N` sets the slippage on a stop and an early
exit; `--only a,b` prints the rules whose names start so.

Usage: python3 -I -B pop_early_exit_study.py <the helper's candles folder> [--own] [--pess] [--slip 3] [--only stop,as]
"""
import argparse
import glob
import collections
import datetime
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'vwap-setup'))
import live_start_study as ls  # noqa: E402
import pop_break_study as pb  # noqa: E402
import pop_tf_study as pt  # noqa: E402
from bk_tf_study import load, aggregate, minute_of, TZ  # noqa: E402
from pinesim import simulate_pop  # noqa: E402

SLIP, TP, SL = 1.0, 20.0, 10.0
PESS = False        # --pess: the buy's own one-minute candle's low counts as after the buy (the worst case for a tight stop)


def ema(xs, n):
    k, e, out = 2 / (n + 1), None, []
    for x in xs:
        e = x if e is None else e + k * (x - e)
        out.append(e)
    return out


def rma(xs, n):
    e, out = None, []
    for x in xs:
        e = x if e is None else e + (x - e) / n
        out.append(e)
    return out


def sma(xs, n):
    out, s = [], 0.0
    for i, x in enumerate(xs):
        s += x
        if i >= n:
            s -= xs[i - n]
        out.append(s / n if i >= n - 1 else None)
    return out


def indicators(bars, day):
    """Per 3-minute candle: MACD line / signal / histogram, RSI and its SMA, ATR, the basis, the band, the session VWAP."""
    c = [b['c'] for b in bars]
    macd = [a - b for a, b in zip(ema(c, 12), ema(c, 26))]
    sig = ema(macd, 9)
    up = [0.0] + [max(c[i] - c[i - 1], 0.0) for i in range(1, len(c))]
    dn = [0.0] + [max(c[i - 1] - c[i], 0.0) for i in range(1, len(c))]
    au, ad = rma(up, 14), rma(dn, 14)
    rsi = [100.0 if d == 0 else 100 - 100 / (1 + u / d) for u, d in zip(au, ad)]
    tr = [bars[0]['h'] - bars[0]['l']] + [max(bars[i]['h'] - bars[i]['l'], abs(bars[i]['h'] - c[i - 1]), abs(bars[i]['l'] - c[i - 1])) for i in range(1, len(bars))]
    mid = sma(c, 20)
    dev = [None if i < 19 else statistics.pstdev(c[i - 19:i + 1]) for i in range(len(c))]
    vwap, pv, v = [], 0.0, 0.0
    for b in bars:
        if b['t'].date() != day:
            vwap.append(None)
            continue
        pv += (b['h'] + b['l'] + b['c']) / 3 * b['v']
        v += b['v']
        vwap.append(pv / v if v > 0 else None)
    return dict(macd=macd, sig=sig, hist=[m - s for m, s in zip(macd, sig)], rsi=rsi, rsi_ma=sma(rsi, 14), atr=rma(tr, 14), basis=sma(c, 15),
                ema20=ema(c, 20),                                   # the basis of the helper's own band (src/band.ts) and of the script's BRK band
                mid=mid, upper=[None if m is None or d is None else m + 2 * d for m, d in zip(mid, dev)], vwap=vwap)


def pops(data):
    """The yellow POPs the rule takes (pop_break_exit_study.pops) with their 3-minute candles and the indicators on them."""
    out = []
    for (tk, day), rows in data.items():
        bars = aggregate(rows, 3)
        index = {b['t']: i for i, b in enumerate(bars)}
        one = [r for r in rows if r['t'].date() == day]
        ind = None
        for a in simulate_pop(bars, p=dict(len=15, up=10.0, tol=0.0, wait=20), back_at='touch', band=True, body=True):
            if a['kind'] != 'pop' or a['weak'] or a['t'].date() != day:
                continue
            sent = a['t'] + datetime.timedelta(minutes=3)
            if a['ran_pct'] is None or a['ran_pct'] < 12 - 1e-9 or a['close'] < pt.MIN_PRICE:
                continue
            rng = next((r for r in pt.RANGES if r[0] <= minute_of(sent) < r[1]), None)
            k0 = next((k for k, r in enumerate(one) if r['t'] >= sent), None)
            if rng is None or k0 is None:
                continue
            if ind is None:
                ind = indicators(bars, day)
            i = index[a['t']]
            out.append(dict(tk=tk, day=day, sent=sent, rng=rng, one=one, k0=k0, close=a['close'], high=bars[i]['h'], bars=bars, index=index, pi=i, ind=ind, minutes=3, rows=rows))
    return out


def bucket(t):
    m = t.hour * 60 + t.minute
    return t.replace(hour=m // 3 * 3 // 60, minute=m // 3 * 3 % 60)


def play(c, rule):
    """The trade under one early exit → (pct, how). `rule(c)` → (first stop or None, sign(k) or None) for this trade."""
    one, j, E = c['one'], c['j'], c['E']
    first, sign = rule(c) if rule else (None, None)
    stop = max(E * (1 - SL / 100), first) if first else E * (1 - SL / 100)
    target = E * (1 + TP / 100)
    start = j
    if one[j]['o'] < E * 0.99999:           # bought on the way up: the candle's high came after, its low maybe before
        start = j + 1
        if PESS and one[j]['l'] <= stop:
            return (stop * (1 - SLIP / 100) / E - 1) * 100, 'stop'
        if one[j]['h'] >= target:
            return TP, 'take-profit'
        if one[j]['c'] <= stop:
            return (stop * (1 - SLIP / 100) / E - 1) * 100, 'stop'
        if sign and sign(j) and j + 1 < len(one):
            return (one[j + 1]['o'] * (1 - SLIP / 100) / E - 1) * 100, 'early'
    for k in range(start, len(one)):
        o = one[k]['o']
        if one[k]['l'] <= stop:
            return (min(stop, o) * (1 - SLIP / 100) / E - 1) * 100, 'stop'
        if one[k]['h'] >= target:
            return (max(target, o) / E - 1) * 100, 'take-profit'
        if sign and sign(k) and k + 1 < len(one):
            return (one[k + 1]['o'] * (1 - SLIP / 100) / E - 1) * 100, 'early'
    return (one[-1]['c'] / E - 1) * 100, 'open at the end'


# ---- the signs. Each is `rule(c)` → (first stop | None, sign(k) | None); `sign(k)` is asked at the close of 1m candle k.

def tight(pct):
    return lambda c: (c['E'] * (1 - pct / 100), None)


def atr_stop(mult):
    def rule(c):
        b = c['index'].get(bucket(c['one'][c['j']]['t']))
        atr = c['ind']['atr'][b - 1] if b else None       # the last closed 3m candle before the buy's
        return (c['E'] - mult * atr, None) if atr else (None, None)
    return rule


def time_stop(minutes, need=0.0):
    def rule(c):
        t0, state = c['one'][c['j']]['t'], {'done': False}

        def sign(k):
            if state['done'] or (c['one'][k]['t'] - t0).total_seconds() < (minutes - 1) * 60:
                return False
            state['done'] = True
            return c['one'][k]['c'] <= c['E'] * (1 + need / 100)
        return None, sign
    return rule


def on_1m(test, in_loss=False):
    def rule(c):
        def sign(k):
            return test(c, k) and (not in_loss or c['one'][k]['c'] < c['E'])
        return None, sign
    return rule


def on_3m(test, in_loss=False):
    """`test(c, b)` on the 3m candle b that candle k closes (the next 1m candle starts another 3m one)."""
    def rule(c):
        state = {}

        def sign(k):
            one = c['one']
            if k + 1 >= len(one) or bucket(one[k + 1]['t']) == bucket(one[k]['t']):
                return False
            b = c['index'].get(bucket(one[k]['t']))
            if b is None or b < 2:
                return False
            return test(c, b, state) and (not in_loss or one[k]['c'] < c['E'])
        return None, sign
    return rule


I = lambda c, name, b: c['ind'][name][b]


def macd_cross(c, b, s):
    return I(c, 'hist', b) < 0


def macd_falling(c, b, s):
    h = c['ind']['hist']
    return h[b] < h[b - 1] < h[b - 2]


def rsi_under(level):
    return lambda c, b, s: I(c, 'rsi', b) < level


def rsi_under_ma(c, b, s):
    ma = I(c, 'rsi_ma', b)
    return ma is not None and I(c, 'rsi', b) < ma


def under(name):
    return lambda c, b, s: I(c, name, b) is not None and c['bars'][b]['c'] < I(c, name, b)


# ---- cutting a failing trade earlier (the operator, 2026-12-08: "I'm trying to cut loss earlier as possible, so they
# don't hurt the profitable ones … how can we improve it? What else can you suggest? Think harder")

def fill_bar(c):
    return c['index'].get(bucket(c['one'][c['j']]['t']))


def best_since(c, b):
    """The highest price since the buy, by the 3-minute candles up to b (a high over the buy inside the buy's own candle
    came with the buy or after it: a buy stop fills on the way up)."""
    b0 = fill_bar(c)
    return max(x['h'] for x in c['bars'][b0:b + 1]) if b0 is not None and b >= b0 else c['E']


def never_worked(pct, up):
    """A close pct% under the buy by a trade that was never up% over it."""
    return lambda c, b, s: c['bars'][b]['c'] < c['E'] * (1 - pct / 100) and best_since(c, b) < c['E'] * (1 + up / 100)


def first_candle_fails(c, b, s):
    """The candle the buy filled in closes back under the buy."""
    return b == fill_bar(c) and c['bars'][b]['c'] < c['E']


def early_cut(pct, minutes):
    """A close pct% under the buy, within `minutes` of it only."""
    def test(c, b, s):
        since = (c['bars'][b]['t'] + datetime.timedelta(minutes=3) - c['one'][c['j']]['t']).total_seconds() / 60
        return since <= minutes and c['bars'][b]['c'] < c['E'] * (1 - pct / 100)
    return test


def two_closes_under(c, b, s):
    b0 = fill_bar(c)
    return b0 is not None and b - 1 >= b0 and c['bars'][b]['c'] < c['E'] and c['bars'][b - 1]['c'] < c['E']


def gave_back(up, to):
    """A trade that was up% over the buy closes back under to% over it."""
    return lambda c, b, s: best_since(c, b) >= c['E'] * (1 + up / 100) and c['bars'][b]['c'] < c['E'] * (1 + to / 100)


def either(*rules):
    """Sold at the first of several signs."""
    def rule(c):
        signs = [r(c)[1] for r in rules]
        return None, lambda k: any(sign is not None and sign(k) for sign in signs)
    return rule


M1 = {}


def under_1m_middle(c, k):
    """The one-minute candle k closed under the middle line of the one-minute band (the SMA of the last 20 one-minute
    closes, the day before's among them: the indicator on the operator's chart, "BB · 1 20 SMA close 2")."""
    key = id(c['rows'])
    if key not in M1:
        M1[key] = (sma([r['c'] for r in c['rows']], 20), len(c['rows']) - len(c['one']))
    mid, off = M1[key]
    m = mid[off + k] if off >= 0 and c['rows'][off + k] is c['one'][k] else None
    return m is not None and c['one'][k]['c'] < m


def back_in_band(c, b, s):
    up = I(c, 'upper', b)
    if up is None:
        return False
    if c['bars'][b]['c'] > up:
        s['was_over'] = True
        return False
    return bool(s.get('was_over'))


def red_volume_pop(c, b, s):
    bar = c['bars'][b]
    return bar['c'] < bar['o'] and bar['v'] >= c['bars'][c['pi']]['v']


def red_volume_avg(c, b, s):
    bar = c['bars'][b]
    before = [x['v'] for x in c['bars'][max(0, b - 5):b]]
    return bar['c'] < bar['o'] and bool(before) and bar['v'] >= 2 * statistics.fmean(before)


RULES = (
    ('as set: the stop, nothing else', None),
    ('stop -7%', tight(7)),
    ('stop -5%', tight(5)),
    ('stop 2 ATR under the buy', atr_stop(2)),
    ('stop 1.5 ATR under the buy', atr_stop(1.5)),
    ('stop 1 ATR under the buy', atr_stop(1)),
    ('6 min after the buy, not over it', time_stop(6)),
    ('9 min after the buy, not over it', time_stop(9)),
    ('15 min after the buy, not over it', time_stop(15)),
    ('30 min after the buy, not over it', time_stop(30)),
    ('15 min after the buy, not 5% over it', time_stop(15, 5)),
    ('a 1m close back under the POP high', on_1m(lambda c, k: c['one'][k]['c'] < c['high'])),
    ('a 3m close back under the POP high', on_3m(lambda c, b, s: c['bars'][b]['c'] < c['high'])),
    ('a 3m close under the buy', on_3m(lambda c, b, s: c['bars'][b]['c'] < c['E'])),
    ('a 3m close 2% under the buy', on_3m(lambda c, b, s: c['bars'][b]['c'] < c['E'] * 0.98)),
    ('a 3m close 3% under the buy', on_3m(lambda c, b, s: c['bars'][b]['c'] < c['E'] * 0.97)),
    ('a 3m close 4% under the buy', on_3m(lambda c, b, s: c['bars'][b]['c'] < c['E'] * 0.96)),
    ('a 1m close 3% under the buy', on_1m(lambda c, k: c['one'][k]['c'] < c['E'] * 0.97)),
    ('a 1m close 5% under the buy', on_1m(lambda c, k: c['one'][k]['c'] < c['E'] * 0.95)),
    ('a 3m close 5% under the buy', on_3m(lambda c, b, s: c['bars'][b]['c'] < c['E'] * 0.95)),
    ('cut: 3% under, never 3% up', on_3m(never_worked(3, 3))),
    ('cut: 3% under, never 5% up', on_3m(never_worked(3, 5))),
    ('cut: 2% under, never 3% up', on_3m(never_worked(2, 3))),
    ('cut: the buy\'s own candle closes under the buy', on_3m(first_candle_fails)),
    ('cut: 3% under, in the first 9 min only', on_3m(early_cut(3, 9))),
    ('cut: 3% under, in the first 15 min only', on_3m(early_cut(3, 15))),
    ('cut: 3% under, in the first 30 min only', on_3m(early_cut(3, 30))),
    ('cut: two closes running under the buy', on_3m(two_closes_under)),
    ('cut: was 8% up, closes back under the buy', on_3m(gave_back(8, 0))),
    ('cut: was 10% up, closes back under +2%', on_3m(gave_back(10, 2))),
    ('cut: was 5% up, closes back under the buy', on_3m(gave_back(5, 0))),
    ('cut: 3% under, or was 8% up and back under the buy', on_3m(lambda c, b, s: c['bars'][b]['c'] < c['E'] * 0.97 or gave_back(8, 0)(c, b, s))),
    ('cut: 9 min not over the buy, or 3% under never 3% up', either(time_stop(9), on_3m(never_worked(3, 3)))),
    ('cut: 9 min not over the buy, or a close 3% under', either(time_stop(9), on_3m(lambda c, b, s: c['bars'][b]['c'] < c['E'] * 0.97))),
    ('12 min after the buy, not over it', time_stop(12)),
    ('a 3m close under the basis', on_3m(under('basis'))),
    ('a 3m close under the session VWAP', on_3m(under('vwap'))),
    ('MACD line under its signal', on_3m(macd_cross)),
    ('MACD line under its signal, in loss', on_3m(macd_cross, True)),
    ('MACD histogram falls two candles', on_3m(macd_falling)),
    ('MACD histogram falls two candles, in loss', on_3m(macd_falling, True)),
    ('RSI under 50', on_3m(rsi_under(50))),
    ('RSI under 50, in loss', on_3m(rsi_under(50), True)),
    ('RSI under 60, in loss', on_3m(rsi_under(60), True)),
    ('RSI under its SMA 14', on_3m(rsi_under_ma)),
    ('RSI under its SMA 14, in loss', on_3m(rsi_under_ma, True)),
    ('a close under the band\'s middle', on_3m(under('mid'))),
    ('a close under the band\'s middle, in loss', on_3m(under('mid'), True)),
    # the operator, 2026-12-08: "lets make conditional stp, so we keep our default -10% stp also if candle closes under
    # the bb basis we close": the same line on the helper's own band (an EMA), and on the one-minute band of their chart
    # "can we apply this to only failing ones which are with the negative pnl??": in loss (above), and deeper in loss
    ('a close under the band\'s middle, 3% in loss', on_3m(lambda c, b, s: under('mid')(c, b, s) and c['bars'][b]['c'] < c['E'] * 0.97)),
    ('a close under the band\'s middle, 5% in loss', on_3m(lambda c, b, s: under('mid')(c, b, s) and c['bars'][b]['c'] < c['E'] * 0.95)),
    ('a close under the band\'s middle, 7% in loss', on_3m(lambda c, b, s: under('mid')(c, b, s) and c['bars'][b]['c'] < c['E'] * 0.93)),
    ('a 3m close under the EMA 20 (the helper\'s band)', on_3m(under('ema20'))),
    ('a 3m close under the EMA 20, in loss', on_3m(under('ema20'), True)),
    ('a 1m close under the 1m band\'s middle', on_1m(under_1m_middle)),
    ('a 1m close under the 1m band\'s middle, in loss', on_1m(under_1m_middle, True)),
    ('back under the band\'s upper line', on_3m(back_in_band)),
    ('back under the upper line, in loss', on_3m(back_in_band, True)),
    ('a red 3m candle on the POP candle\'s volume', on_3m(red_volume_pop)),
    ('a red 3m candle on 2x the last five\'s volume', on_3m(red_volume_avg)),
    ('a red 3m candle on 2x volume, in loss', on_3m(red_volume_avg, True)),
)


def main():
    global SLIP, PESS, SL
    ap = argparse.ArgumentParser()
    ap.add_argument('candles')
    ap.add_argument('--own', action='store_true')
    ap.add_argument('--pess', action='store_true')
    ap.add_argument('--slip', type=float, default=1.0)
    ap.add_argument('--only', default='')
    ap.add_argument('--stop', type=float, default=SL, help='the stop, % under the buy (10 as the plan has it)')
    ap.add_argument('--delay', type=float, default=0.0, help="the buy is sent this many minutes after the alert (it still ends 15 minutes after the alert)")
    ap.add_argument('--run', action='store_true', help="the base exit is the helper's runOverBand (a trade over the band at the target is kept, its stop to +10%, sold at a 3m close under the band); an early exit acts until the target trades")
    args = ap.parse_args()
    SLIP, PESS, SL = args.slip, args.pess, args.stop
    if args.run:
        import band_break_study as bb
        bb.SLIP, bb.PESS = SLIP, PESS
        bands, plain = {}, play

        def kept(c, rule):
            pct, how = plain(c, rule)
            if how == 'early':
                return pct, how
            key = id(c['bars'])
            if key not in bands:
                bands[key] = bb.band(c['bars'])
            first = rule(c)[0] if rule else None             # a rule's own first stop (a tighter one) stands in the kept exit too
            sl = SL if not first else min(SL, (1 - first / c['E']) * 100)
            return bb.play_run(c['one'], c['j'], c['E'], c['bars'], bands[key][0], bands[key][1], 'band', 10, tp=TP, sl=sl)[:2]
        globals()['play'] = kept
    data = load(args.candles)
    if args.own:
        own = {(os.path.basename(f)[:-5], datetime.date.fromisoformat(os.path.basename(os.path.dirname(f)))) for f in glob.glob(os.path.join(args.candles, '*', '*.json'))}
        data = {k: v for k, v in data.items() if k in own}
    rules = [r for r in RULES if not args.only or any(r[0].startswith(x) for x in args.only.split(','))]
    pt.RANGES = ls.ONE
    cands = pops(data)
    days = sorted({c['day'] for c in cands})
    filled = []
    for c in cands:
        if args.delay > 0:
            # the order goes out later: what traded over the trigger before that is not bought
            start = c['sent'] + datetime.timedelta(minutes=args.delay)
            k0 = next((k for k in range(c['k0'], len(c['one'])) if c['one'][k]['t'] >= start), None)
            f = None if k0 is None else pb.stop_buy(dict(c, k0=k0), c['high'] * 1.01, 15)
        else:
            f = pb.stop_buy(c, c['high'] * 1.01, 15)
        if f is not None:
            filled.append(dict(c, j=f[0], E=f[1]))
    filled.sort(key=lambda c: (c['one'][c['j']]['t'], c['sent']))

    def chosen(per_day):
        taken, n, out = set(), collections.Counter(), []
        for c in filled:
            key = (c['tk'], c['day'])
            if key in taken or (per_day and n[c['day']] >= per_day):
                continue
            taken.add(key)
            n[c['day']] += 1
            out.append(c)
        return out

    net_of = lambda c, pct, how: 3 * pct - ls.fees(dict(E=c['E'], pct=pct, how=how, quarter=False), 300, ls.fixed)
    print(f"{len(data)} stock-days{' (their own day\'s files only)' if args.own else ''}, {days[0]} → {days[-1]}; {len(cands)} yellow POPs the rule takes, "
          f"{len(filled)} buys that would fill; $300 a trade, all at +{TP:g}%, stop -{SL:g}%; slippage {SLIP:g}%"
          f"{'; the low of the buy\'s own minute counts' if PESS else ''}; net after commissions")
    for per_day, lab in ((5, 'THE PLAN: 5 A DAY'), (None, 'EVERY FILL (one trade a stock a day)')):
        trs = chosen(per_day)
        base = [play(c, None) for c in trs]
        stopped = [i for i, (_, how) in enumerate(base) if how == 'stop']
        won = [i for i, (_, how) in enumerate(base) if how == 'take-profit']
        print(f"\n{lab}: {len(trs)} trades; as set {len(won)} reach +{TP:g}%, {len(stopped)} are stopped, {len(trs) - len(won) - len(stopped)} still open at the day's end")
        print(f"  {'':<46}{'win':>5} {'net':>7} {'no best 2':>9} {'days +':>6}   {'losers sold first':>22}   {'winners sold first':>22}   "
              + ' / '.join(f'{d:%m-%d}' for d in days))
        for name, rule in rules:
            got = [play(c, rule) for c in trs]
            net = [net_of(c, pct, how) for c, (pct, how) in zip(trs, got)]
            per = [sum(n for n, c in zip(net, trs) if c['day'] == d) for d in days]
            cut = [got[i][0] for i in stopped if got[i][1] != 'stop' or got[i][0] > base[i][0] + 0.01]
            hurt = [got[i][0] for i in won if got[i][1] != 'take-profit']
            cut_s = f"{len(cut):>2} of {len(stopped):<2} at {statistics.fmean(cut):+5.1f}%" if cut else f" 0 of {len(stopped):<2}          "
            hurt_s = f"{len(hurt):>2} of {len(won):<2} at {statistics.fmean(hurt):+5.1f}%" if hurt else f" 0 of {len(won):<2}          "
            print(f"  {name:<46}{100 * sum(n > 0 for n in net) / len(net):>4.0f}% {sum(net):>+6.0f}$ {sum(sorted(net, reverse=True)[2:]):>+8.0f}$ "
                  f"{sum(x > 0 for x in per):>3}/{len(days)}   {cut_s:>22}   {hurt_s:>22}   " + ' / '.join(f'{x:+.0f}' for x in per))

    # how fast the stopped trades fell
    trs = chosen(None)
    mins, lows = [], []
    for c in trs:
        pct, how = play(c, None)
        if how != 'stop':
            continue
        one, j, E = c['one'], c['j'], c['E']
        k = next((k for k in range(j, len(one)) if one[k]['l'] <= E * 0.9 and (k > j or one[k]['c'] <= E * 0.9)), None)
        if k is not None:
            mins.append((one[k]['t'] - one[j]['t']).total_seconds() / 60)
            lows.append(max((r['h'] for r in one[j:k + 1]), default=E) / E * 100 - 100)
    # what is known as the buy fills, and how those trades end (as set)
    print("\n  what is known as the buy fills (every fill, as set):")
    got = [(c, *play(c, None)) for c in trs]

    def split(label, key, cuts):
        vals = sorted(key(c) for c, _, _ in got)
        lo, hi = (vals[len(vals) // 3], vals[2 * len(vals) // 3]) if cuts is None else cuts
        for name, want in ((f"under {lo:.1f}%", lambda x: x < lo), (f"{lo:.1f}% to {hi:.1f}%", lambda x: lo <= x < hi), (f"{hi:.1f}% and more", lambda x: x >= hi)):
            some = [(c, pct, how) for c, pct, how in got if want(key(c))]
            if not some:
                continue
            net = [net_of(c, pct, how) for c, pct, how in some]
            print(f"    {label + ' ' + name:<64}{len(some):>4} trades  {100 * sum(n > 0 for n in net) / len(net):>3.0f}% in profit  {sum(net):>+6.0f}$  {statistics.fmean(net):>+6.2f} a trade  "
                  f"{sum(how == 'stop' for _, _, how in some):>2} stopped")
    split("the POP candle's wick: its high over its close,", lambda c: (c['high'] / c['close'] - 1) * 100, None)
    split("the buy over the POP candle's close,", lambda c: (c['E'] / c['close'] - 1) * 100, None)
    split("minutes from the alert to the fill,", lambda c: (c['one'][c['j']]['t'] - c['sent']).total_seconds() / 60, (3.0, 9.0))
    if mins:
        mins.sort()
        print(f"\n  the {len(mins)} trades the stop took (every fill): minutes from the buy to the stop: median {statistics.median(mins):.0f}, "
              f"a quarter within {mins[len(mins) // 4]:.0f}, three quarters within {mins[3 * len(mins) // 4]:.0f}; "
              f"within 3 min {sum(m <= 3 for m in mins)}, 3-10 min {sum(3 < m <= 10 for m in mins)}, 10-30 min {sum(10 < m <= 30 for m in mins)}, later {sum(m > 30 for m in mins)}; "
              f"their best gain before the stop: median {statistics.median(lows):+.1f}%, {sum(x >= 5 for x in lows)} were up 5% or more first")


if __name__ == '__main__':
    main()
