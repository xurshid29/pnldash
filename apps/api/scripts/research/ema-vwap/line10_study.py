"""The white lines on 10-minute candles with a Bollinger band of length 10: a push, the drop back to the basis, the break.

The operator, 2026-12-08, with 10-minute charts of EVRL (12-04) and AUID (12-08), looking for a higher win rate than the
POP plan's: "Can you measure such breakouts? So, the idea is, 10min candle's with BollingBands with length 10, red
candle's drop and pull back around its basis line and break out the level they dropped. If I'm not mistaken our BRK has
been built for that. But, when I check not all breakouts displayed the BRK, for example, EVRL screenshot. I think we
should measure white lines not BRKs. Also, if it's needed we should wait longer for breakouts to be fired".

The charts carry a separate indicator, "BB 10 SMA close 2" (basis blue, upper red), and our script, whose section 11
(BRK, v59) draws a white line at a push's high while its pullback waits for the break, and a purple "BRK" (gray "brk"
when weak) when the price trades over that line.

The candles are the chart's: built from the helper's saved TWS one-minute candles, the minutes that traded between
04:00 and 20:00 New York only (TradingView has no candle for a minute without a trade: pop_htf_study.chart), on the
clock. The band is TradingView's: the basis the SMA of the last N closes (or the script's EMA: pinesim.brk_band), the
upper line 2 x ta.stdev (the N closes around their own mean, / N) over it.

  the push      a candle closes over the upper band; while new highs come its high rises with each.
  the line      the script's rule for the pullback's start: a later candle's low within 1% over the basis (or over the
                session VWAP when that lies between the basis and the upper band), or 5% under the push's high. The
                white line stands at the push's high (the level) from that candle on. It ends when a candle trades
                over it (the break; a breaking candle that closes over the band is the next push), when a candle
                closes more than 3% under the basis, `wait` candles after the pullback began (60 in the script), and
                at the day's end (the script starts over on a new day). The state machine here is section 11's,
                statement for statement; with the EMA basis it is checked against pinesim.simulate_brk on every
                stock-day (the header says so).

Three definitions, side by side:
  W   every white line. A buy stop rests at the level from the close of the candle that began the pullback (the
      moment the line exists) to the line's end.
  P   a white line whose pullback came to around the basis, the operator's description: the order is placed only
      from the close of the first candle of the pullback whose low stood within x% over the basis (or under it):
      x = 1, 2, 3, 5 and 10; and "1/3": the low in the lower third of the way from the basis up to the upper band
      (what "around the basis" looks like on a chart whose band is wide). A line broken before that is not bought.
  B   the script's own BRK mark on these candles and this band: the break of a white line inside a candle that
      starts between 04:00 and 16:00 New York, on a gainer (a POP alert needs the same filter, so from the stock's
      first POP alert on it is passed; before it, the day's high 10% over the prior close, as far as the files know
      it); purple when the push was 10% or more (the close before it -> its high), its biggest candle 5 times the
      20 candles before it and the level 20% or more over the prior close, and it is one of the ticker's first
      three purple ones of the day (the server's cap); gray otherwise. pinesim.simulate_brk cannot take an SMA
      basis, so B on the "10 SMA" band is this script's copy of it with the basis swapped; nothing else differs.
      Its buy is the same buy stop at the level, filled in the breaking candle. B (purple or gray) is therefore W
      without the lines broken outside 04:00-16:00 and without the buys at a high that only equals the level.

  the buy       a buy stop at the level, limit 1% over it. It fills in the first one-minute candle (traded, 04:00-20:00)
                whose high reaches the level while the order rests: at the level, or at that minute's open when it
                opened over it; not at all when that open is over the limit (the line is then used up). Two variants
                are printed beside it: the order jumped over rests at its limit for 15 minutes and fills if the price
                comes back (bought on the way down: that minute's low counts against the stop); and the stop one tick
                over the level (the script's "trades over": a high that only equals the level does not buy).
  the trades    one trade a stock at a time (the next only when the last is over), or one a stock a day; the first five
                fills a day, and every fill; $300 a trade, net of live_start_study.py's commission estimate.
  the exits     as set today (pop_real_scan.play: all at +20%, the stop -10%, kept past +20% while that price stands
                over the upper band of the 2-minute candles, the stop then at +10%, sold at a 2-minute close under the
                band); plain +20% / -10%; +10% / -10%; +10% / -5%; +7% / -5%; a stop one tick under the pullback's low
                (the lowest low from the candle that began the pullback to the minute before the buy) with +10% and
                with +20%; and "ride the band": that stop, no target, sold at the next minute's open after a candle of
                the signal's timeframe closes under its basis. 1% slippage on every stop and on a sale at a close.
  the counts    normal (a stop in the buy's own minute counts only when that minute closes under it) and hard (the low
                of the buy's own minute counts against the stop).

LOOK-AHEAD: a candle file exists only for a stock that had a real POP alert that day, so a break before the stock's
first real POP alert of the New York day is a buy of a stock already known to pop later. Only buys whose trigger minute
begins after that alert are counted (any colour from 12-01; on 11-30 only a yellow POP's stock was saved, so its first
yellow one); the "any time" figure is printed beside it and is look-ahead. The alerts: data/pop_brk_live_1208.csv
(the server's), and for alerts after its last row the helper's own journal (auto_decision / auto_alert). Two blocks of
section 2 say where the look-ahead sits: the buys before the first POP alert by how long before it they came, and the
same lines on the stock-days with NO POP alert, which the files hold only as the day before of a later day's file
(picked by what the stock did the day after: a weaker look-ahead of its own, and the band starts cold).

Sections: 1 the two screenshots as a check of the replica (`--only-check` prints it alone), and the same machine on
3-minute candles against the real BRK alerts; 2 the main table (10-minute candles, band 10 SMA), the look-ahead, one
trade a stock a day, the hard count, the buy's variants, and the exits one by one; 3 how long the line may wait, with
and without the "3% under the basis" ending, and carried over the night; 4 other candles (3, 5, 10, 15 minutes) and
bands (10 SMA, the script's EMA at 10 and at 20); 5 the filters; 6 the POP plan on the same days (pop_real_scan.py's own
functions on the real alerts) under the same exits; 7 the trades of one definition (`--list`); then a later,
unfinished day apart.

What the data cannot show: a 10-minute line on a stock with no POP alert that day is seen only in the part above; a
file ends three hours after the stock's last alert unless the next day's file holds the day whole, so a trade still
open then is valued at its last candle; a buy stop is taken as filled at its price inside a one-minute candle, which a
thin stock in a fast minute does not give (the paper account's fills have been worse than any replay here); the "20%
over the prior close" test needs the prior regular close, which a few stock-days do not have (they fail it); the helper
keeps writing files, so a rerun can complete a day's last trades and move its numbers a little.

Usage: python3 -I -B line10_study.py <the helper's logs folder> [--alerts data/pop_brk_live_1208.csv] [--to 2026-12-07]
       [--list P1/3] [--check EVRL:2026-12-04,AUID:2026-12-08] [--only-check]      (wide lines: read it with `| less -S`)
       [--basis ema]   the main tables on the script's own band (its basis an EMA: the lines the operator's chart draws)
       [--over 1]      the buy stop that many % over the white line
"""
import argparse
import bisect
import collections
import csv
import datetime
import glob
import json
import os
import statistics
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', 'vwap-setup'))
import bk_close_study as bk  # noqa: E402
import first_of_hour_study as foh  # noqa: E402  (prior_close: the files, else the cached daily candles; it makes no request)
import pinesim  # noqa: E402
import pop_htf_study as phs  # noqa: E402
import pop_real_scan as prs  # noqa: E402
from bk_tf_study import load, minute_of, ET  # noqa: E402

TASHKENT = datetime.timezone(datetime.timedelta(hours=5))
GRAY_FROM = datetime.date(2026, 12, 1)          # the helper has a gray POP's candles from here (first_of_hour_study.py)
FOREVER = datetime.datetime(2100, 1, 1, tzinfo=ET)
SLIP = 1.0
PESS = False                                    # the hard count: the low of the buy's own minute counts against the stop
REST = datetime.timedelta(minutes=15)           # how long an order jumped over rests at its limit (the second variant of the buy)
STRONG = dict(push=10.0, pvol=5.0, gain=20.0)   # the script's weak tests (brPushMin, brPushVol, brGainMin)
GAINER, CAP = 10.0, 3                           # the gainer filter's 10% (minDayGain); TV_SETUP.br_cap
BASE = dict(tf=10, n=10, kind='sma', tol=1.0, loose=5.0, fail=3.0, wait=60, carry=False)
OVER = 0.0                                      # --over: the buy stop this many % over the white line (W and P; a BRK is bought at its break)
AS_SET = ('plan', 20.0, 10.0, True)             # +20% / -10%, kept over the 2-minute band
PLAIN = ('plan', 20.0, 10.0, False)
EXITS = (('as set: +20% / -10%, kept over the 2m band', AS_SET), ('plain +20% / -10%', PLAIN), ('+10% / -10%', ('plan', 10.0, 10.0, False)),
         ('+10% / -5%', ('plan', 10.0, 5.0, False)), ('+7% / -5%', ('plan', 7.0, 5.0, False)),
         ("+10%, stop a tick under the pullback's low", ('low', 10.0, False)), ("+20%, stop a tick under the pullback's low", ('low', 20.0, False)),
         ('ride the band: that stop, sold at a close under the basis', ('low', None, True)))
DEFS = (('W', 'W   every white line', ('w',)),
        ('P1', 'P   the pullback within 1% of the basis', ('p', 1.0)), ('P2', 'P   ... within 2%', ('p', 2.0)), ('P3', 'P   ... within 3%', ('p', 3.0)),
        ('P5', 'P   ... within 5%', ('p', 5.0)), ('P10', 'P   ... within 10%', ('p', 10.0)), ('P1/3', 'P   ... in the lower third to the band', ('f', 1 / 3)),
        ('Bany', "B   the script's BRK, purple or gray", ('b', False)), ('Bpurple', "B   the script's BRK, purple only", ('b', True)))
DEF = {k: d for k, _, d in DEFS}
NAME = {k: n for k, n, _ in DEFS}
ENDS = {'stop': 'the stop', 'target': 'the target', 'kept': 'kept past +20%', 'open': "open at the file's end", 'basis': 'a close under the basis'}


def clock(t, fmt='%m-%d %H:%M'):
    return t.astimezone(TASHKENT).strftime(fmt)


def tick_of(px):
    return 0.01 if px >= 1 else 0.0001


# ---------------------------------------------------------------------------------------------------------------------
# the alerts and the candles

def first_pops(path, logs):
    """(ticker, New York day) → the moment of the stock's first real POP alert of that day; the csv's last moment; and
    every stock-day with a POP alert of any colour."""
    first, last, popped = {}, None, set()

    def put(tk, t):
        key = (tk, t.date())
        first[key] = min(t, first.get(key, t))
        popped.add(key)
    for r in csv.DictReader(open(path)):
        t = datetime.datetime.fromtimestamp(int(r['ts']), ET)
        last = t if last is None else max(last, t)
        if r['stage'] == 'pop':
            popped.add((r['ticker'], t.date()))
            if r['weak'] != 't' or t.date() >= GRAY_FROM:
                put(r['ticker'], t)
    for f in sorted(glob.glob(os.path.join(logs, '*.jsonl'))):            # the alerts after the csv's last row, as the helper heard them
        for line in open(f):
            try:
                e = json.loads(line)
            except ValueError:
                continue
            pop = (e.get('type') == 'auto_decision' and e.get('stage', 'pop') != 'back') or (e.get('type') == 'auto_alert' and ':pop:' in str(e.get('alert_id')))
            if pop and e.get('alert_at') and e.get('ticker'):
                t = prs.when(e['alert_at'])
                if last is None or t > last:
                    put(e['ticker'], t)
    return first, last, popped


def contexts(logs, first, popped):
    """Every stock-day whose file is in that day's own folder → what a study of it needs; and, apart, the stock-days
    with no POP alert of any colour, which are in the files only as the day before of a later day's file."""
    folder = os.path.join(logs, 'candles')
    data = load(folder)
    closes = bk.regular_closes(folder)
    own = phs.stock_days(folder, data, False)

    def ctx(tk, day, rows):
        one = [r for r in rows if r['t'].date() == day]
        return dict(tk=tk, day=day, rows=rows, one=one, times=[r['t'] for r in one], bands={}, seen=first.get((tk, day)),
                    pc=foh.prior_close(closes, tk, day, one), sig={}, lines={}) if one else None
    out = [c for c in (ctx(tk, day, rows) for (tk, day), rows in sorted(own.items())) if c]
    other = [c for c in (ctx(tk, day, rows) for (tk, day), rows in sorted(data.items()) if (tk, day) not in own and (tk, day) not in popped) if c]
    return data, closes, out, other


def band(bars, n, kind, mult=2.0):
    """TradingView's Bollinger band on these candles → (basis, upper), None while it has none: the basis the SMA of the
    last n closes ('sma') or the script's EMA ('ema': pinesim.brk_band), the upper line mult x ta.stdev over it."""
    closes = [b['c'] for b in bars]
    if kind == 'ema':
        return pinesim.brk_band(closes, n, mult)
    basis, upper = [], []
    for i in range(len(closes)):
        if i < n - 1:
            basis.append(None)
            upper.append(None)
            continue
        w = closes[i - n + 1:i + 1]
        m = sum(w) / n
        basis.append(m)
        upper.append(m + mult * (sum((x - m) ** 2 for x in w) / n) ** 0.5)
    return basis, upper


def signal(c, tf, n, kind):
    """The chart's candles of `tf` minutes (the minutes that traded, 04:00-20:00, on the clock; 'vw' = the session VWAP
    of the one-minute candles as it stands at the candle's close) and their band → (bars, basis, upper, index by start)."""
    if tf not in c['sig']:
        bars = []
        for r in pinesim.with_session_vwap(phs.chart(c['rows'])):
            start = prs.start_of(r['t'], tf)
            if bars and bars[-1]['t'] == start:
                b = bars[-1]
                b['h'], b['l'], b['c'], b['v'], b['vw'] = max(b['h'], r['h']), min(b['l'], r['l']), r['c'], b['v'] + r['v'], r['vw']
            else:
                bars.append(dict(t=start, o=r['o'], h=r['h'], l=r['l'], c=r['c'], v=r['v'], vw=r['vw']))
        c['sig'][tf] = dict(bars=bars, index={b['t']: i for i, b in enumerate(bars)}, bands={})
    s = c['sig'][tf]
    if (n, kind) not in s['bands']:
        s['bands'][(n, kind)] = band(s['bars'], n, kind)
    basis, upper = s['bands'][(n, kind)]
    return s['bars'], basis, upper, s['index']


# ---------------------------------------------------------------------------------------------------------------------
# the white lines: the script's section 11, statement for statement (pinesim.simulate_brk), with the line kept

def white_lines(bars, basis, upper, tol=1.0, loose=5.0, fail=3.0, wait=60, carry=False):
    """→ the lines, in order: dict(push, top, touch: the candles of the push's first close over the band, of its high
    and of the pullback's start (the line's first candle); level; to: 'basis' | 'vwap' | 'part'; frm: the close before
    the push; quiet: the 20 candles' average volume before it; vmax: its biggest candle; low: the pullback's lowest low
    before the break; dist: [(candle, its low over the basis %, the same as a part of the way to the upper band)] for
    the pullback's candles; end: the candle that ended it; how: 'broke' | 'under' | 'wait' | 'day' | None (standing when
    the candles end); again: the breaking candle closed over the band, the next push).
    `fail` None: no "closed under the basis" ending. `carry`: the day's end does not end a line (nor a push)."""
    out, ph, cur, prev_day = [], 0, None, None
    level = top = push = touch = frm = quiet = vmax = vrun = None
    for i, b in enumerate(bars):
        new_day = prev_day is not None and b['t'].date() != prev_day
        prev_day = b['t'].date()
        vol_avg20 = sum(x['v'] for x in bars[i - 20:i]) / 20 if i >= 20 else None
        prev_c = bars[i - 1]['c'] if i >= 1 else None
        if new_day and not carry:
            if ph == 2:
                cur.update(end=i, how='day')
            ph = 0
        mid, up = basis[i], upper[i]
        if mid is None or up is None:
            continue
        h, low, c, v = b['h'], b['l'], b['c'], b['v']
        if ph == 2:
            if h > level:
                cur.update(end=i, how='broke', again=c > up)
                if c > up:
                    ph, level, top, push, frm, quiet, vmax, vrun = 1, h, i, i, prev_c, vol_avg20, v, v
                else:
                    ph = 0
            else:
                cur['low'] = min(cur['low'], low)
                cur['dist'].append((i, (low / mid - 1) * 100, (low - mid) / (up - mid) if up > mid else 0.0))
                under = fail is not None and c < mid * (1 - fail / 100)
                if under or i - touch >= wait:
                    cur.update(end=i, how='under' if under else 'wait')
                    ph = 0
        elif ph == 1:
            vrun = max(vrun, v)
            if h > level:
                level, top, vmax = h, i, vrun
            else:
                vw = b.get('vw')
                via_v = vw is not None and mid < vw < up
                ref = vw if via_v else mid
                near = low <= ref * (1 + tol / 100)
                if near or (loose > 0 and low <= level * (1 - loose / 100)):
                    ph, touch = 2, i
                    cur = dict(push=push, top=top, touch=i, level=level, to=('vwap' if via_v else 'basis') if near else 'part', frm=frm, quiet=quiet,
                               vmax=vmax, low=low, dist=[(i, (low / mid - 1) * 100, (low - mid) / (up - mid) if up > mid else 0.0)], end=None, how=None, again=False)
                    out.append(cur)
        elif c > up:
            ph, level, top, push, frm, quiet, vmax, vrun = 1, h, i, i, prev_c, vol_avg20, v, v
    return out


def readings(ln, pc):
    """The script's readings of a line's push, known when the line appears → (push %, pvol x, gain %, strong)."""
    push = (ln['level'] / ln['frm'] - 1) * 100 if ln['frm'] else None
    pvol = ln['vmax'] / ln['quiet'] if ln['quiet'] else None
    gain = (ln['level'] / pc - 1) * 100 if pc else None
    strong = push is not None and push >= STRONG['push'] and pvol is not None and pvol >= STRONG['pvol'] and gain is not None and gain >= STRONG['gain']
    return push, pvol, gain, strong


def day_high_gain(bars, i, pc):
    """The script's dayHighGain at candle i: the day's high so far against the prior regular close, %; None unknown."""
    if not pc:
        return None
    day, hi, k = bars[i]['t'].date(), bars[i]['h'], i - 1
    while k >= 0 and bars[k]['t'].date() == day:
        hi = max(hi, bars[k]['h'])
        k -= 1
    return (hi / pc - 1) * 100


def lines_of(c, cfg):
    """The stock-day's lines under these settings, each with its readings and the script's mark for its break."""
    key = tuple(sorted(cfg.items()))
    if key in c['lines']:
        return c['lines'][key]
    bars, basis, upper, _ = signal(c, cfg['tf'], cfg['n'], cfg['kind'])
    lines = white_lines(bars, basis, upper, cfg['tol'], cfg['loose'], cfg['fail'], cfg['wait'], cfg['carry'])
    span, purple = datetime.timedelta(minutes=cfg['tf']), collections.Counter()
    for ln in lines:
        ln['push_pct'], ln['pvol'], ln['gain'], ln['strong'] = readings(ln, c['pc'])
        ln['mark'], ln['why'] = None, ''
        if ln['how'] != 'broke':
            continue
        b = bars[ln['end']]
        # the gainer filter: a POP alert needs it too, so from the stock's first POP alert of the day on it is passed;
        # before that, the day's high against the prior close as far as the files know it
        popped = c['seen'] is not None and b['t'].date() == c['day'] and b['t'] + span > c['seen']
        g = None if popped else day_high_gain(bars, ln['end'], c['pc'] if b['t'].date() == c['day'] else None)
        if not pinesim._brk_hours(b['t']):
            ln['why'] = 'the breaking candle starts outside 04:00-16:00 New York'
        elif g is not None and g < GAINER:
            ln['why'] = f"not a gainer yet (the day's high {g:+.0f}% on the prior close)"
        elif not ln['strong']:
            ln['mark'], ln['why'] = 'gray', weak_words(ln['push_pct'], ln['pvol'], ln['gain'])
        else:
            purple[b['t'].date()] += 1
            ln['mark'] = 'purple' if purple[b['t'].date()] <= CAP else 'over the cap'
            ln['why'] = '' if ln['mark'] == 'purple' else f"the ticker's purple BRK number {purple[b['t'].date()]} of the day (the server announces {CAP})"
    c['lines'][key] = lines
    return lines


def weak_words(push, pvol, gain):
    """Which of the script's weak tests fail, in words."""
    out = []
    if push is None or push < STRONG['push']:
        out.append('the push unknown' if push is None else f'the push {push:.1f}% (under 10%)')
    if pvol is None or pvol < STRONG['pvol']:
        out.append("the push's volume unknown" if pvol is None else f"the push's biggest candle {pvol:.1f}x the 20 before it (under 5x)")
    if gain is None or gain < STRONG['gain']:
        out.append('the prior close unknown' if gain is None else f'the level {gain:+.0f}% on the day (under +20%)')
    return ', '.join(out)


def brks_of(c, cfg):
    """The lines read as the script's alerts (for the check against pinesim.simulate_brk) → [(t, top, off, bars, weak, pull %)]."""
    bars, basis, upper, _ = signal(c, cfg['tf'], cfg['n'], cfg['kind'])
    out = []
    for ln in white_lines(bars, basis, upper, cfg['tol'], cfg['loose'], cfg['fail'], cfg['wait'], False):
        if ln['how'] == 'broke' and pinesim._brk_hours(bars[ln['end']]['t']):
            pc = c['pc'] if bars[ln['end']]['t'].date() == c['day'] else None
            out.append((bars[ln['end']]['t'], ln['level'], ln['to'], ln['end'] - ln['touch'], not readings(ln, pc)[3], round((ln['level'] / ln['low'] - 1) * 100, 6)))
    return out


# ---------------------------------------------------------------------------------------------------------------------
# the buy

def active_from(ln, define):
    """The candle at whose close the order is placed, or None."""
    if define[0] == 'p':
        return next((i for i, pct, _ in ln['dist'] if pct <= define[1]), None)
    if define[0] == 'f':
        return next((i for i, _, part in ln['dist'] if part <= define[1]), None)
    return ln['touch']


def window(ln, bars, span, start_i):
    """The moments the order rests between → (from, to)."""
    if ln['how'] is None:
        end = FOREVER
    elif ln['how'] == 'day':
        end = bars[ln['end']]['t']                                # the next day's first candle: the script starts over
    else:
        end = bars[ln['end']]['t'] + span
    return bars[start_i]['t'] + span, end


def fill(c, level, start, end, strict=False, rest=False):
    """A buy stop at `level`, limit 1% over it, resting from `start` to `end` on the day's one-minute candles →
    None (never triggered) or dict(k: the trigger's minute, j: the fill's minute or None when it was jumped over, E,
    own: 'up' (bought on the way up, as the neighbours count it) | 'down' (at the limit as the price came back: the
    minute's low is after the buy) | 'open' (at a later minute's open))."""
    one, times, limit = c['one'], c['times'], level * 1.01
    k = bisect.bisect_left(times, start)
    while k < len(one) and times[k] < end:
        r = one[k]
        if r['v'] > 0 and 240 <= minute_of(r['t']) < 1200 and (r['h'] > level if strict else r['h'] >= level):
            px = max(level, r['o'])
            if px <= limit:
                return dict(k=k, j=k, E=px, own='up')
            if rest:                                                 # triggered over its limit: it rests there
                if r['l'] <= limit:
                    return dict(k=k, j=k, E=limit, own='down')
                for m in range(k + 1, len(one)):
                    if times[m] >= times[k] + REST:
                        break
                    q = one[m]
                    if q['v'] > 0 and q['o'] <= limit:
                        return dict(k=k, j=m, E=q['o'], own='open')
                    if q['v'] > 0 and q['l'] <= limit:
                        return dict(k=k, j=m, E=limit, own='down')
            return dict(k=k, j=None, E=None, own=None)
        k += 1
    return None


CANDS = {}


def candidates(ctxs, cfg, name, rest=False, over=False, tag='own'):
    """Every order of the definition on every stock-day → (the buys: dict(c, ln, k, j, E, own, t, after, low, cfg),
    lines a day whose order rested at some moment after the stock's first POP alert, the orders jumped over)."""
    key = (tuple(sorted(cfg.items())), name, rest, over, tag, OVER)
    if key in CANDS:
        return CANDS[key]
    define, span = DEF[name], datetime.timedelta(minutes=cfg['tf'])
    out, n_lines, jumped = [], collections.Counter(), collections.Counter()
    for c in ctxs:
        bars = signal(c, cfg['tf'], cfg['n'], cfg['kind'])[0]
        day_end = datetime.datetime.combine(c['day'], datetime.time(20, 0), ET)
        for ln in lines_of(c, cfg):
            if define[0] == 'b':
                if ln['how'] != 'broke' or ln['mark'] is None or (define[1] and ln['mark'] != 'purple'):
                    continue
                start, end, strict, level = bars[ln['end']]['t'], bars[ln['end']]['t'] + span, True, ln['level']
            else:
                at = active_from(ln, define)
                if at is None:
                    continue
                start, end = window(ln, bars, span, at)
                strict, level = over, ln['level'] * (1 + OVER / 100)
            if c['seen'] is not None and max(start, c['seen']) < min(end, day_end):
                n_lines[c['day']] += 1
            f = fill(c, level, start, end, strict, rest)
            if f is None:
                continue
            after = c['seen'] is not None and c['times'][f['k']] >= c['seen']
            if f['j'] is None:
                if after:
                    jumped[c['day']] += 1
                continue
            # the pullback's low as the buy knows it: the candles from the pullback's start to the one before the buy's, and the buy's candle's minutes before the buy
            cs = prs.start_of(c['times'][f['j']], cfg['tf'])
            low, i = bars[ln['touch']]['l'], ln['touch'] + 1
            while i < len(bars) and bars[i]['t'] < cs:
                low, i = min(low, bars[i]['l']), i + 1
            m = f['j'] - 1
            while m >= 0 and c['times'][m] >= cs:
                if c['one'][m]['v'] > 0:
                    low = min(low, c['one'][m]['l'])
                m -= 1
            out.append(dict(f, c=c, ln=ln, t=c['times'][f['j']], trig=c['times'][f['k']], after=after, low=low, cfg=cfg))
    CANDS[key] = (out, n_lines, jumped)
    return CANDS[key]


# ---------------------------------------------------------------------------------------------------------------------
# the exits

def play_plan(c, j, E, tp, sl, keep, own='up', floor=10.0, tf=2):
    """pop_real_scan.play (the plan's exit) with the minute it ends in → (pct, how, k). `own` 'down' / 'open': the buy's
    own minute is after the buy (its low counts; bought on the way down its high does not)."""
    one = c['one']
    target, stop, keep_at = E * (1 + tp / 100), E * (1 - sl / 100), E * (1 + floor / 100)
    bars, _, upper, index = prs.band_of(c, tf)
    running = False
    for k in range(j, len(one)):
        r, o, first = one[k], one[k]['o'], k == j
        if not running:
            if r['l'] <= stop and (not first or PESS or own != 'up' or r['c'] <= stop):
                return (min(stop, stop if first else o) * (1 - SLIP / 100) / E - 1) * 100, 'stop', k
            if r['h'] < target or (first and own == 'down'):
                continue
            at = max(target, target if first else o)
            b = index.get(prs.start_of(r['t'], tf))
            before = b - 1 if b is not None else None
            band_at = upper[before] if keep and before is not None and before >= 0 else None
            if band_at is None or at <= band_at:
                return (at / E - 1) * 100, 'target', k
            running = True
            if r['c'] <= keep_at:
                return (keep_at * (1 - SLIP / 100) / E - 1) * 100, 'kept', k
        elif r['l'] <= keep_at:
            return (min(keep_at, o) * (1 - SLIP / 100) / E - 1) * 100, 'kept', k
        if k + 1 < len(one) and prs.start_of(one[k + 1]['t'], tf) != prs.start_of(r['t'], tf):
            b = index.get(prs.start_of(r['t'], tf))
            if b is not None and upper[b] is not None and bars[b]['c'] < upper[b]:
                return (one[k + 1]['o'] * (1 - SLIP / 100) / E - 1) * 100, 'kept', k + 1
    return (one[-1]['c'] / E - 1) * 100, 'kept' if running else 'open', len(one) - 1


def play_low(c, j, E, stop, tp, own='up', ride=None):
    """A stop at a price (a tick under the pullback's low) with a target `tp`% over the buy, or, with `ride` = (the
    signal's candles, their basis, their index, their minutes), no target: sold at the next minute's open after a
    candle of the signal closes under its basis → (pct, how, k)."""
    one = c['one']
    target = E * (1 + tp / 100) if tp is not None else None
    for k in range(j, len(one)):
        r, o, first = one[k], one[k]['o'], k == j
        if r['l'] <= stop and (not first or PESS or own != 'up' or r['c'] <= stop):
            return (min(stop, stop if first else o) * (1 - SLIP / 100) / E - 1) * 100, 'stop', k
        if target is not None and r['h'] >= target and not (first and own == 'down'):
            return (max(target, target if first else o) / E - 1) * 100, 'target', k
        if ride is not None and k + 1 < len(one) and prs.start_of(one[k + 1]['t'], ride[3]) != prs.start_of(r['t'], ride[3]):
            b = ride[2].get(prs.start_of(r['t'], ride[3]))
            if b is not None and ride[1][b] is not None and ride[0][b]['c'] < ride[1][b]:
                return (one[k + 1]['o'] * (1 - SLIP / 100) / E - 1) * 100, 'basis', k + 1
    return (one[-1]['c'] / E - 1) * 100, 'open', len(one) - 1


MEMO = {}


def settle(f, ex):
    """One buy under one exit → (pct, how, the minute it ends in)."""
    c, cfg = f['c'], f['cfg']
    key = (id(c), f['j'], f['E'], f['own'], ex, PESS) + ((f['low'], cfg['tf'], cfg['n'], cfg['kind']) if ex[0] == 'low' else ())
    if key not in MEMO:
        if ex[0] == 'plan':
            MEMO[key] = play_plan(c, f['j'], f['E'], ex[1], ex[2], ex[3], f['own'])
        else:
            stop = f['low'] - tick_of(f['low'])
            bars, basis, _, index = signal(c, cfg['tf'], cfg['n'], cfg['kind'])
            MEMO[key] = play_low(c, f['j'], f['E'], stop, ex[1], f['own'], (bars, basis, index, cfg['tf']) if ex[2] else None)
    return MEMO[key]


def take(cands, ex, per_day=None, once=False):
    """The trades, in the order of the fills: one trade a stock at a time (`once`: one a stock a day), the first
    `per_day` fills of a day (None: every one)."""
    out, busy, done, n = [], {}, set(), collections.Counter()
    for f in sorted(cands, key=lambda f: (f['t'], f['c']['tk'])):
        key = (f['c']['tk'], f['c']['day'])
        if (once and key in done) or (key in busy and f['t'] <= busy[key]) or (per_day and n[key[1]] >= per_day):
            continue
        pct, how, k = settle(f, ex)
        busy[key] = f['c']['times'][k]
        done.add(key)
        n[key[1]] += 1
        out.append(dict(f=f, pct=pct, how=how, k=k, net=prs.net_of(f['E'], pct, how)))
    return out


# ---------------------------------------------------------------------------------------------------------------------
# the tables

def summary(trs, days):
    nets = sorted((t['net'] for t in trs), reverse=True)
    per = [sum(t['net'] for t in trs if t['f']['c']['day'] == d) for d in days]
    return dict(n=len(trs), win=100 * sum(x > 0 for x in nets) / len(nets) if nets else 0.0, avg=statistics.fmean(t['pct'] for t in trs) if trs else 0.0,
                net=sum(nets), rest=sum(nets[2:]), per=per, up=sum(x > 0.005 for x in per))


def cells(s, by_day=True):
    if not s['n']:
        return f"{0:>4} {'':>4} {'':>7} {'':>7} {'':>7} {'':>4}" + ('  ' + ' '.join(f"{'':>5}" for _ in s['per']) if by_day else '')
    return (f"{s['n']:>4} {s['win']:>3.0f}% {s['avg']:>+6.1f}% {s['net']:>+6.0f}$ {s['rest']:>+6.0f}$ {s['up']:>2}/{len(s['per'])}"
            + ('  ' + ' '.join(f'{x:>+5.0f}' for x in s['per']) if by_day else ''))


def part_head(days, by_day=True):
    return f"{'n':>4} {'win':>4} {'avg':>7} {'net':>7} {'-best2':>7} {'d+':>4}" + ('  ' + ' '.join(f'{d:%m-%d}' for d in days) if by_day else '')


def head(days, label='', width=44, extra='', by_day=True):
    return f"  {label:<{width}}{extra}{'FIVE A DAY:':>12} {part_head(days, by_day)}   | {'EVERY FILL:':>12} {part_head(days, by_day)}"


def keep(cands, days, after=True, price=None, hours=None, strong=False, want=None):
    """The buys of these days that pass the filters (by what is known when the order is placed, and the trigger's minute)."""
    out = []
    for f in cands:
        if f['c']['day'] not in days or (after and not f['after']):
            continue
        if price is not None and f['ln']['level'] < price:
            continue
        if hours is not None and not hours[0] <= minute_of(f['trig']) < hours[1]:
            continue
        if strong and not f['ln']['strong']:
            continue
        if want is not None and not want(f):
            continue
        out.append(f)
    return out


def row(label, cands, days, ex, once=False, width=44, extra='', by_day=True):
    five, every = (summary(take(cands, ex, per, once), days) for per in (5, None))
    return f"  {label:<{width}}{extra}{'':>12} {cells(five, by_day)}   | {'':>12} {cells(every, by_day)}"


# ---------------------------------------------------------------------------------------------------------------------
# section 1: the screenshots

def check(ctxs, closes, tk, day, expect):
    c = next((c for c in ctxs if c['tk'] == tk and c['day'] == day), None)
    print(f"\n  {tk} {day} (the New York day; the times below are Asia/Tashkent). The screenshot: {expect}")
    if c is None:
        print(f"    no candle file for {tk} in the {day} folder yet (the helper saves a stock three hours after its last alert): NOT CHECKED")
        return
    prev = max((r['t'].date() for r in phs.chart(c['rows']) if r['t'].date() < day), default=day)       # the trading day before (not a Sunday night's session)
    since, span = datetime.datetime.combine(prev, datetime.time(16, 0), ET), datetime.timedelta(minutes=10)
    rows = [r for r in c['rows'] if r['t'].date() <= day]
    seen = clock(c['seen'], '%H:%M') if c['seen'] else 'none in the alerts'
    print(f"    the candles run {clock(rows[0]['t'])} -> {clock(rows[-1]['t'])}; the stock's first POP alert of the day: {seen}; the prior regular close {c['pc'] if c['pc'] else 'unknown'}")
    for n, kind, words in ((10, 'sma', "the operator's indicator, BB 10 SMA: the band this study measures"), (10, 'ema', "the script's band with its length set to 10: its basis is an EMA"),
                           (20, 'ema', "the script's band as it ships: 20, EMA")):
        cfg = dict(BASE, n=n, kind=kind)
        bars = signal(c, 10, n, kind)[0]
        lines = [ln for ln in lines_of(c, cfg) if since <= bars[ln['touch']]['t'] and bars[ln['touch']]['t'].date() <= day]
        print(f"\n    10-minute candles, band {n} / 2 {kind.upper()} ({words}): {len(lines)} lines from {clock(since)} on")
        for ln in lines:
            t0 = bars[ln['touch']]['t']
            own_day = t0.date()
            pc = c['pc'] if own_day == day else foh.prior_close(closes, tk, own_day, [r for r in c['rows'] if r['t'].date() == own_day])
            push, pvol, gain, strong = readings(ln, pc)
            near = min(ln['dist'], key=lambda d: d[1])
            came = {'basis': 'a low at the basis', 'vwap': 'a low at the VWAP', 'part': '5% off the high'}[ln['to']]
            num = lambda x, fmt: '?' if x is None else format(x, fmt)
            said = (f"      line {ln['level']:<7.4g} the push {clock(bars[ln['push']]['t'], '%H:%M')}->{clock(bars[ln['top']]['t'], '%H:%M')} "
                    f"({num(push, '+.0f')}%, {num(pvol, '.1f')}x, the level {num(gain, '+.0f')}% on the day) | drawn from the {clock(t0)} candle ({came}); "
                    f"the pullback came to {near[1]:+.1f}% of the basis ({near[2]:.2f} of the way up to the band) | ")
            if ln['how'] == 'broke':
                b = bars[ln['end']]
                m = next((r for r in rows if b['t'] <= r['t'] < b['t'] + span and r['v'] > 0 and r['h'] > ln['level']), None)
                if own_day == day:
                    mark = {'purple': 'a purple BRK', 'gray': 'a gray brk: ' + ln['why'], 'over the cap': 'purple, not announced: ' + ln['why'], None: 'NO MARK: ' + ln['why']}[ln['mark']]
                elif not pinesim._brk_hours(b['t']):
                    mark = 'NO MARK: the breaking candle starts outside 04:00-16:00 New York'
                else:
                    mark = 'a purple BRK' if strong else 'a gray brk: ' + weak_words(push, pvol, gain)
                said += (f"BROKEN in the {clock(b['t'], '%H:%M')} candle (the minute {clock(m['t'], '%H:%M') if m else '?'}), {ln['end'] - ln['touch']} candles after the line began"
                         f" | the script's rule: {mark}")
            else:
                end = bars[ln['end']]['t'] if ln['how'] else None
                why = {'under': f"a close 3% under the basis (the {clock(end, '%H:%M') if end else '?'} candle)", 'wait': f"{BASE['wait']} candles",
                       'day': "the day's end (the script starts over on a new day)", None: 'nothing: it stands when the candles end'}[ln['how']]
                off = FOREVER if end is None else (end if ln['how'] == 'day' else end + span)
                touched = next((r for r in rows if t0 + span <= r['t'] < off and r['v'] > 0 and r['h'] >= ln['level']), None)
                later = next((r for r in rows if r['t'] >= off and r['v'] > 0 and 240 <= minute_of(r['t']) < 1200 and r['h'] > ln['level']), None)
                said += f"NOT broken; ended by {why}"
                if touched is not None:
                    said += f"; a high AT the level at {clock(touched['t'], '%H:%M')} (a buy stop at the level fills there; the script wants a trade over it)"
                if later is not None:
                    said += f" | the price went over the level at {clock(later['t'])} with the line gone: NO MARK (the setup was off)"
            print(said)


# ---------------------------------------------------------------------------------------------------------------------
# section 6: the POP plan

def pop_plan(logs, data, days):
    """The helper's real yellow POP alerts with their candles, as pop_real_scan.main reads them → (heard, with candles,
    those that pass today's rules)."""
    alerts, seen = [], set()
    for f in sorted(glob.glob(os.path.join(logs, '*.jsonl'))):
        for line in open(f):
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if e.get('type') != 'auto_decision' or e.get('stage', 'pop') == 'back' or not e.get('alert_at') or e.get('alert_id') in seen:
                continue
            seen.add(e.get('alert_id'))
            sent = prs.when(e['alert_at'])
            if sent.date() not in days:
                continue
            alerts.append(dict(tk=e['ticker'], sent=sent.replace(second=0, microsecond=0), day=sent.date(), price=e.get('price') or 0, ran=e.get('ran_pct'),
                               on_list=bool(e.get('on_list')), list_rv=e.get('list_rvol1'), high=e.get('pop_high'), reason=e.get('reason'), spread=e.get('spread_pct')))
    usable = []
    for a in alerts:
        rows = data.get((a['tk'], a['day']))
        if not rows:
            continue
        one = [r for r in rows if r['t'].date() == a['day']]
        if a['high'] is None:                                        # before script v56: the candle's high off the candles
            width = 3 if a['day'] >= datetime.date(2026, 12, 2) else 1
            a['high'] = max((r['h'] for r in one if a['sent'] - datetime.timedelta(minutes=width) <= r['t'] < a['sent']), default=None)
        k0 = next((k for k, r in enumerate(one) if r['t'] >= a['sent']), None)
        if a['high'] is None or k0 is None:
            continue
        a.update(rows=rows, one=one, k0=k0, bands={})
        usable.append(a)
    return alerts, usable, [a for a in usable if prs.by_todays_rules(a)]


# ---------------------------------------------------------------------------------------------------------------------

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs')
    ap.add_argument('--alerts', default=os.path.join(HERE, 'data', 'pop_brk_live_1208.csv'))
    ap.add_argument('--to', default='2026-12-07', help='the last New York day of the tables (a later, unfinished day is printed apart)')
    ap.add_argument('--list', default='P1/3', help='the definition whose trades section 7 lists: ' + ', '.join(k for k, _, _ in DEFS))
    ap.add_argument('--check', default='EVRL:2026-12-04,AUID:2026-12-08')
    ap.add_argument('--only-check', action='store_true', help='section 1 alone (a stock whose file was saved after the tables were run)')
    ap.add_argument('--basis', default='sma', choices=('sma', 'ema'), help="the band's basis in the main tables: the chart's BB indicator (sma) or the script's own (ema)")
    ap.add_argument('--over', type=float, default=0.0, help='the buy stop this many %% over the white line (the operator, 12-08: "maybe add +1%% or +2%%")')
    args = ap.parse_args()
    global PESS, OVER
    OVER = args.over
    BASE['kind'] = args.basis
    last_day = datetime.date.fromisoformat(args.to)

    first, csv_end, popped = first_pops(args.alerts, args.logs)
    data, closes, ctxs, other = contexts(args.logs, first, popped)
    days = sorted({c['day'] for c in ctxs if c['day'] <= last_day})
    late = sorted({c['day'] for c in ctxs if c['day'] > last_day})
    main_ctxs = [c for c in ctxs if c['day'] in days]
    print(f"{len(main_ctxs)} stock-days (a stock with a POP alert of its own that day; their own day's files) on {len(days)} days: {', '.join(f'{d:%m-%d}' for d in days)} (New York); "
          f"{sum(c['seen'] is not None for c in main_ctxs)} with the stock's first POP alert known; the alerts' file ends {csv_end:%m-%d %H:%M} New York; "
          f"$300 a trade, net of commissions; fills and exits on one-minute candles")

    # ---- the check of the machine against the script's replica
    bad, n_brk = [], 0
    for tf, n in ((3, 20), (10, 20), (10, 10)):
        for c in main_ctxs:
            bars = signal(c, tf, n, 'ema')[0]
            want = [(x['t'], x['top'], x['off'], x['bars'], x['weak'], round(x['pull_pct'], 6))
                    for x in pinesim.simulate_brk(bars, dict(len=n), lambda d, c=c: c['pc'] if d == c['day'] else None)]
            n_brk += len(want)
            if brks_of(c, dict(BASE, tf=tf, n=n, kind='ema')) != want:
                bad.append((c['tk'], c['day'], tf, n))
    print(f"the white lines' machine against pinesim.simulate_brk (the script's section 11) with the EMA basis, on 3-minute candles (20) and 10-minute ones (20 and 10): "
          f"{n_brk} BRKs, {'identical on every stock-day' if not bad else f'DIFFERENT on {len(bad)}: {bad[:4]}'}")

    # ---- 1. the screenshots
    print("\n1. THE TWO SCREENSHOTS as a check of the replica (the white lines on 10-minute candles; a line is drawn from the candle that began its pullback, and an order")
    print("   can rest at it from that candle's close)")
    notes = {'EVRL': "white lines near 1.05 (the evening before, about 04:40-05:00; broken by the first candle after 14:00, no BRK), near 1.37 (broken about 14:50, a purple BRK) "
                     "and near 1.83 (about 19:40-19:50, not broken)",
             'AUID': "white lines near 0.348 (17:30-18:20, a purple BRK about 18:20) and near 0.432 (about 19:20-19:30, a gray brk at the break)"}
    for item in args.check.split(','):
        tk, d = item.split(':')
        check(ctxs, closes, tk, datetime.date.fromisoformat(d), notes.get(tk, 'none described'))

    if args.only_check:
        return

    # ---- the same machine at 3 minutes against the real BRK alerts
    real = collections.defaultdict(set)
    for r in csv.DictReader(open(args.alerts)):
        if r['stage'] == 'brk':
            t = datetime.datetime.fromtimestamp(int(r['ts']), ET)
            real[(r['ticker'], t.date())].add((prs.start_of(t, 3), r['weak'] == 't'))
    brk_days = sorted({d for _, d in real if d in days})
    if brk_days:
        n_file = n_reach = hit = near = same = n_rep = 0
        for c in main_ctxs:
            if c['day'] in brk_days:
                mine = {(t, weak) for t, _, _, _, weak, _ in brks_of(c, dict(BASE, tf=3, n=20, kind='ema')) if t.date() == c['day']}
                theirs = real.get((c['tk'], c['day']), set())
                reach = {(t, w) for t, w in theirs if t <= c['times'][-1]}
                three = datetime.timedelta(minutes=3)
                n_rep, n_file, n_reach = n_rep + len(mine), n_file + len(theirs), n_reach + len(reach)
                hit += sum(any(t == u for u, _ in mine) for t, _ in reach)
                near += sum(any(abs(t - u) <= three for u, _ in mine) for t, _ in reach)
                same += len(reach & mine)
        n_real = sum(len(v) for (_, d), v in real.items() if d in brk_days)
        print(f"\n  the same machine on 3-minute candles with the script's own band (20, EMA) against the REAL BRK alerts of {', '.join(f'{d:%m-%d}' for d in brk_days)}: "
              f"{n_real} real alerts (one a candle), {n_file} of them on a stock-day with a file (the rest: stocks with no POP alert that day, or none saved), {n_reach} before the file's last candle; "
              f"the replica marks {hit} of those candles ({same} in the same colour; {near} within a candle) and sends {n_rep} in all")

    W1 = 46

    def table(title, cfg, names, ex, filt=None, rest=False, over=False, once=False, look=True):
        print(f"\n  {title}")
        print(head(days, 'the definition', W1, f"{'lines/day':>10}{'fills':>7}{'jumped':>7}"))
        for name in names:
            cands, n_lines, jumped = candidates(ctxs, cfg, name, rest, over)
            got = keep(cands, days, True, **(filt or {}))
            print(row(NAME[name], got, days, ex, once, W1, f"{sum(n_lines[d] for d in days) / len(days):>10.1f}{len(got):>7}{sum(jumped[d] for d in days):>7}"))
            if look:
                anyt = keep(cands, days, False, **(filt or {}))
                print(row('      at any time of the day (LOOK-AHEAD)', anyt, days, ex, once, W1, f"{'':>10}{len(anyt):>7}{'':>7}"))

    # ---- 2. the main table
    names = [k for k, _, _ in DEFS]
    print("\n2. THE MAIN TABLE: 10-minute candles, band 10 / 2 SMA; the line as the script ends it (3% under the basis, 60 candles, the day's end); no filter;")
    print("   one trade a stock at a time; only buys after the stock's first POP alert of the day (under each, the same at any time of the day: look-ahead)")
    print("   lines/day = lines whose order rested after the first POP alert; fills = buys filled after it; jumped = orders the price jumped over (not bought);")
    print("   win = in profit after commissions; avg = the average % a trade; -best2 = the net without the two best trades; d+ = days in profit")
    for ename, ex in EXITS[:2]:
        table(f"the exit {ename}", BASE, names, ex)

    # where the look-ahead sits: the buys before the stock's first POP alert, by how long before it
    w_all = keep(candidates(ctxs, BASE, 'W')[0], days, False)
    pre = [f for f in w_all if not f['after'] and f['c']['seen'] is not None]

    def flat(fs, ex=AS_SET):
        nets = [prs.net_of(f['E'], *settle(f, ex)[:2]) for f in fs]
        return f"{len(nets):>4} buys, {100 * sum(x > 0 for x in nets) / len(nets):>3.0f}% in profit, {statistics.fmean(nets):>+6.2f}$ a buy, {sum(nets):>+6.0f}$" if nets else f"{0:>4} buys"
    print("\n  WHERE THE LOOK-AHEAD SITS (W, every buy on its own, the exit as set): the buys before the stock's first POP alert of the day are in the files only because that alert came")
    print(f"    after the first POP alert (what is counted):  {flat([f for f in w_all if f['after']])}")
    print(f"    before it (look-ahead):                       {flat(pre)}")
    for lo, hi, words in ((0, 10, 'the POP alert within 10 minutes after the buy (the same move)'), (10, 60, '10 to 60 minutes after'), (60, 1e9, 'more than an hour after')):
        print(f"      {words:<62}{flat([f for f in pre if lo <= (f['c']['seen'] - f['trig']).total_seconds() / 60 < hi])}")

    quiet = [c for c in other if c['day'] in days]
    per_day = collections.Counter(c['day'] for c in quiet)
    print(f"\n  WHAT THE FILES DO NOT HOLD, SEEN IN PART: {len(quiet)} stock-days with no POP alert of any colour that day ({', '.join(f'{d:%m-%d} {per_day[d]}' for d in days)}),")
    print("  in the files only because the stock had one on a later day and that day's file holds the day before whole (so: picked by what they did the day after, a weaker")
    print("  look-ahead of its own; no day before to warm the band). Every buy at any time of the day; one trade a stock at a time:")
    print(head(days, 'the definition | the exit', W1, f"{'fills':>7}"))
    for name in ('W', 'P1/3', 'Bany', 'Bpurple'):
        got = keep(candidates(quiet, BASE, name, tag='other')[0], days, False)
        for ename, ex in (('as set', AS_SET), ('plain', PLAIN)):
            print(row(f"{NAME[name]}"[:W1 - 9] + f" | {ename}", got, days, ex, False, W1, f"{len(got):>7}"))
    ends = collections.Counter(t['how'] for t in take(keep(candidates(quiet, BASE, 'W', tag='other')[0], days, False), PLAIN))
    print(f"  how W's trades end there (plain): {ends['target']} at +20%, {ends['stop']} at the stop, {ends['open']} at neither (valued at the day's last candle)")

    table("one trade a stock a DAY (not: the next when the last is over); the exit as set", BASE, names, AS_SET, once=True, look=False)
    PESS = True
    for ename, ex in EXITS[:2]:
        table(f"THE HARD COUNT (the low of the buy's own minute counts against the stop); the exit {ename}", BASE, names, ex, look=False)
    PESS = False
    table("the buy's second variant: an order jumped over rests at its limit for 15 minutes; the exit as set", BASE, names[:7], AS_SET, rest=True, look=False)
    table("the buy's third variant: the stop one tick over the level (a high that only equals the level does not buy); the exit as set", BASE, names[:7], AS_SET, over=True, look=False)

    short = lambda s: f"{s['n']:>4} {s['win']:>3.0f}% {s['net']:>+6.0f}$ {s['up']:>2}/{len(s['per'])}" if s['n'] else f"{0:>4} {'':>4} {'':>7} {'':>4}"
    short_head = f"{'n':>4} {'win':>4} {'net':>7} {'d+':>4}"
    long_head = part_head(days, False)

    def both(cands, ex):
        return [summary(take(cands, ex, per), days) for per in (5, None)]

    print("\n  THE EXITS, one by one (10-minute candles, band 10 SMA; after the first POP alert; one trade a stock at a time). The win rate is the column to read; the hard count beside it.")
    print(f"  {'':<72} | {'five a day':<{len(long_head)}} | {'every fill':<{len(long_head)}} || {'HARD five a day':<{len(short_head)}} | {'HARD every fill':<{len(short_head)}}")
    print(f"  {'the definition | the exit':<72} | {long_head} | {long_head} || {short_head} | {short_head}")
    for name in ('W', 'P1', 'P5', 'P1/3', 'Bany', 'Bpurple'):
        got = keep(candidates(ctxs, BASE, name)[0], days)
        for ename, ex in EXITS:
            n5, na = both(got, ex)
            PESS = True
            h5, ha = both(got, ex)
            PESS = False
            print(f"  {name:<8}| {ename:<62} | {cells(n5, False)} | {cells(na, False)} || {short(h5)} | {short(ha)}")
    for name in ('W', 'Bpurple'):
        stops = [(1 - (f['low'] - tick_of(f['low'])) / f['E']) * 100 for f in keep(candidates(ctxs, BASE, name)[0], days)]
        if len(stops) >= 4:
            q = statistics.quantiles(stops, n=4)
            print(f"  {name}: the stop a tick under the pullback's low stands a median {q[1]:.1f}% under the buy (a quarter of them within {q[0]:.1f}%, a quarter further than {q[2]:.1f}%); the plan's stands 10% under")

    def wide_head(label, width, extra):
        print(f"  {'':<{width}}{'':<{len(extra)}} | {'AS SET  five a day':<{len(short_head)}} | {'AS SET  every fill':<{len(long_head)}} || {'PLAIN  five a day':<{len(short_head)}} | {'PLAIN +20% / -10%  every fill':<{len(long_head)}}")
        print(f"  {label:<{width}}{extra} | {short_head} | {long_head} || {short_head} | {long_head}")

    def wide_row(label, cands, width, extra):
        a5, aa = both(cands, AS_SET)
        p5, pa = both(cands, PLAIN)
        print(f"  {label:<{width}}{extra} | {short(a5)} | {cells(aa, False)} || {short(p5)} | {cells(pa, False)}")

    # ---- 3. the wait
    print("\n3. HOW LONG THE LINE MAY WAIT (10-minute candles, band 10 SMA; after the first POP alert; one trade a stock at a time)")
    print("   'no 3% ending' = a close 3% under the basis does not end the line; 'carried' = the day's end does not end it either (a line of the evening can be bought the next")
    print("   day, after that day's first POP alert). A line that lives longer also keeps the next push from being read until it ends.")
    for name in ('W', 'P5', 'P1/3'):
        print(f"\n  {NAME[name]}")
        wide_head('the wait | the 3% ending | the day', 62, f"{'lines/day':>10}{'fills':>7}")
        for carry in (False, True):
            for fail in (3.0, None):
                for wait in (6, 12, 30, 60) + ((200,) if carry or fail is None else ()):
                    cands, n_lines, _ = candidates(ctxs, dict(BASE, wait=wait, fail=fail, carry=carry), name)
                    got = keep(cands, days)
                    wide_row(f"{wait:>3} candles | {'3% under the basis' if fail else 'no 3% ending':<18} | {'carried over the night' if carry else 'ends with the day'}", got, 62,
                             f"{sum(n_lines[d] for d in days) / len(days):>10.1f}{len(got):>7}")

    # ---- 4. the grid
    print("\n4. OTHER CANDLES AND BANDS (the line as the script ends it; after the first POP alert; one trade a stock at a time)")
    print("   '10 EMA' is the script's own band with its length set to 10 (what the EVRL screenshot's lines fit); '20 EMA' the script as it ships")
    wide_head('candles | band | the definition', 62, f"{'lines/day':>10}{'fills':>7}")
    for tf in (3, 5, 10, 15):
        for n, kind in ((10, 'sma'), (10, 'ema'), (20, 'ema')):
            for name in ('W', 'P5', 'P1/3', 'Bpurple'):
                cands, n_lines, _ = candidates(ctxs, dict(BASE, tf=tf, n=n, kind=kind), name)
                got = keep(cands, days)
                wide_row(f"{tf:>2}m | {n:>2} {kind.upper()} | {NAME[name]}", got, 62, f"{sum(n_lines[d] for d in days) / len(days):>10.1f}{len(got):>7}")

    # ---- 5. the filters
    print("\n5. THE FILTERS (10-minute candles, band 10 SMA; after the first POP alert; one trade a stock at a time)")
    print("   strong = the script's tests on the push, known when the line appears: 10% or more, its biggest candle 5x the 20 before it, the level 20%+ over the prior close;")
    print("   the hours are the trigger minute's (New York); 'up' = the level against the prior regular close")
    up = lambda lo, hi: (lambda f: f['ln']['gain'] is not None and lo <= f['ln']['gain'] < hi)
    filters = (('no filter', {}), ('the level $0.50 and over', dict(price=0.5)), ('04:00-16:00', dict(hours=(240, 960))),
               ("$0.50 and over, 04:00-16:00 (the plan's own)", dict(price=0.5, hours=(240, 960))), ('strong pushes only', dict(strong=True)),
               ('strong, $0.50 and over, 04:00-16:00', dict(strong=True, price=0.5, hours=(240, 960))),
               ('the pre-market, 04:00-09:30', dict(hours=(240, 570))), ('the pre-market, $0.50 and over', dict(price=0.5, hours=(240, 570))),
               ('the pre-market, strong, $0.50 and over', dict(strong=True, price=0.5, hours=(240, 570))),
               ('regular hours, 09:30-16:00', dict(hours=(570, 960))), ('after hours, 16:00-20:00', dict(hours=(960, 1200))),
               ('the stock up under 20% at the level', dict(want=up(-1e9, 20))), ('... up 20% to 100%', dict(want=up(20, 100))), ('... up 100% and more', dict(want=up(100, 1e9))))
    for name in ('W', 'P5', 'P1/3'):
        print(f"\n  {NAME[name]}")
        wide_head('the filter', W1, f"{'fills':>7}")
        cands = candidates(ctxs, BASE, name)[0]
        for fname, filt in filters:
            got = keep(cands, days, True, **filt)
            wide_row(fname, got, W1, f"{len(got):>7}")

    # ---- 6. the POP plan
    print("\n6. THE POP PLAN ON THE SAME DAYS (pop_real_scan.py's own functions on the helper's real yellow POP alerts that pass today's rules: a buy stop 1% over the POP candle's")
    print("   high for 15 minutes, one trade a stock a day). A replay on candles like the tables above: the paper account's own fills have been worse than it.")
    alerts, usable, base_set = pop_plan(args.logs, data, set(days))
    print(f"   {len(alerts)} yellow POP alerts heard on these days, {len(usable)} with candles, {len(base_set)} pass today's rules")
    print(head(days, 'the exit', 62))

    def plan_row(label, exit_kw):
        parts = []
        for per in (5, None):
            trs = prs.trades(base_set, prs.BASE_BUY, exit_kw, per)
            nets = sorted((t['net'] for t in trs), reverse=True)
            per_day = [sum(t['net'] for t in trs if t['a']['day'] == d) for d in days]
            parts.append(cells(dict(n=len(trs), win=100 * sum(x > 0 for x in nets) / len(nets) if nets else 0.0, avg=statistics.fmean(t['pct'] for t in trs) if trs else 0.0,
                                    net=sum(nets), rest=sum(nets[2:]), per=per_day, up=sum(x > 0.005 for x in per_day))))
        print(f"  {label:<62}{'':>12} {parts[0]}   | {'':>12} {parts[1]}")
    for pess in (False, True):
        prs.PESS = pess
        tag = ' (HARD count)' if pess else ''
        plan_row('as set: +20% / -10%, kept over the 2m band' + tag, dict(prs.BASE_EXIT, tf=2))
        plan_row('the same with the band on 3-minute candles' + tag, dict(prs.BASE_EXIT))
        plan_row('plain +20% / -10%' + tag, dict(prs.BASE_EXIT, keep=False))
        for tp, sl in ((10.0, 10.0), (10.0, 5.0), (7.0, 5.0)):
            plan_row(f'+{tp:g}% / -{sl:g}%' + tag, dict(prs.BASE_EXIT, tp=tp, sl=sl, keep=False))
    prs.PESS = False

    # this script's copy of the plan's exit against the plan's own function, on every buy of the main table
    diff = n_chk = 0
    for name in names:
        for f in keep(candidates(ctxs, BASE, name)[0], days, False):
            for pess in (False, True):
                PESS = prs.PESS = pess
                for kept in (True, False):
                    n_chk += 1
                    diff += play_plan(f['c'], f['j'], f['E'], 20.0, 10.0, kept)[:2] != prs.play(f['c'], f['j'], f['E'], 20.0, 10.0, kept, 10.0, 2, 'band')
    PESS = prs.PESS = False
    print(f"  (this script's copy of the plan's exit against pop_real_scan.play on {n_chk} plays of the main table's buys: {'identical' if not diff else f'{diff} DIFFERENT'})")

    # ---- 7. the trades
    name = args.list
    print(f"\n7. THE TRADES of '{' '.join(NAME[name].split())}' (10-minute candles, band 10 SMA; after the first POP alert; five a day; the exit as set; the fill's time Asia/Tashkent;")
    print("   'plain' = the same buy with +20% / -10%; 'low' = with +10% and the stop a tick under the pullback's low; 'hard' = as set on the hard count, where it differs)")
    trs = take(keep(candidates(ctxs, BASE, name)[0], days), AS_SET, 5)
    for t in trs:
        f, c, ln = t['f'], t['f']['c'], t['f']['ln']
        bars = signal(c, BASE['tf'], BASE['n'], BASE['kind'])[0]
        near = min(ln['dist'], key=lambda d: d[1])
        plain, low = settle(f, PLAIN), settle(f, ('low', 10.0, False))
        PESS = True
        hard = settle(f, AS_SET)
        PESS = False
        up_day = '' if ln['gain'] is None else f", {ln['gain']:+.0f}% on the day"
        print(f"    {clock(f['t'])}  {c['tk']:<6} line {ln['level']:<7.4g} (from {clock(bars[ln['touch']]['t'], '%H:%M')}; the pullback to {near[1]:+.1f}% of the basis{up_day}"
              f"{', a strong push' if ln['strong'] else ''})  bought {f['E']:<7.4g} {t['pct']:>+6.1f}% {t['net']:>+7.2f}$  {ENDS[t['how']]} at {clock(c['times'][t['k']], '%H:%M')}"
              f"   | plain {plain[0]:+.1f}% {ENDS[plain[1]]}   | low {low[0]:+.1f}% {ENDS[low[1]]}" + (f"   | hard {hard[0]:+.1f}% {ENDS[hard[1]]}" if abs(hard[0] - t['pct']) > 0.05 else ''))
    s = summary(trs, days)
    print(f"    {s['n']} trades, {s['win']:.0f}% in profit, {s['net']:+.0f}$ ({s['rest']:+.0f}$ without the two best); by day " + ' / '.join(f'{x:+.0f}' for x in s['per']))

    # ---- the unfinished day
    for d in late:
        part = [c for c in ctxs if c['day'] == d]
        print(f"\nTHE UNFINISHED DAY {d}: PARTIAL ({len(part)} stock-days saved so far, {sum(c['seen'] is not None for c in part)} with their first POP alert known; "
              f"the helper is still writing; in no total above). The exit as set.")
        print(head([d], 'the definition', W1, f"{'fills':>7}"))
        for nm in ('W', 'P5', 'P1/3', 'Bpurple'):
            got = keep(candidates(ctxs, BASE, nm)[0], {d})
            print(row(NAME[nm], got, [d], AS_SET, False, W1, f"{len(got):>7}"))


if __name__ == '__main__':
    main()
